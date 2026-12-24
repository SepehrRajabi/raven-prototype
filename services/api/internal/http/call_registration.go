package http

import (
	"encoding/json"
	"errors"
	"log"
	"sync"
	"time"

	"raven/services/api/internal/database"

	"github.com/gofiber/fiber/v2"
)

// Being in a call takes three records: a seat in the live session, presence in the nest,
// and the person's own presence naming it. Each used to be its own request, so opening a
// call on a slow link waited for all of them in turn. A client may now send its presence
// with the request that opens or joins the call, and get everything in one answer.

// callPresence is the presence a client wants shown while it is in the call.
type callPresence struct {
	State        string `json:"state"`
	Reachability string `json:"reachability"`
}

// callEntryOptions is the optional body of the entry routes. Older clients send none.
type callEntryOptions struct {
	// Presence asks for the whole registration at once.
	Presence *callPresence `json:"presence"`
	// Video says whether the video connections are part of this entry. A client whose
	// video is not up yet enters with its voice and connects video afterwards.
	Video *bool `json:"video"`
}

func parseCallEntryOptions(c *fiber.Ctx) (callEntryOptions, error) {
	var options callEntryOptions
	if len(c.Body()) == 0 {
		return options, nil
	}
	if err := json.Unmarshal(c.Body(), &options); err != nil {
		return options, fiber.NewError(fiber.StatusBadRequest, "invalid call entry payload")
	}
	if options.Presence != nil {
		options.Presence.State = normalizePresenceState(options.Presence.State)
		options.Presence.Reachability = normalizeReachability(options.Presence.Reachability, options.Presence.State)
		if options.Presence.State == "" || options.Presence.Reachability == "" {
			return options, fiber.NewError(fiber.StatusBadRequest, "invalid presence state")
		}
	}
	return options, nil
}

func (o callEntryOptions) withVideo() bool { return o.Video == nil || *o.Video }

// registerInCall seats someone in the nest's live session and shows them there.
func (s *Server) registerInCall(nest Nest, user User, presence *callPresence) (SessionSummary, error) {
	summary, err := s.joinActiveSession(nest, user)
	if err != nil {
		return SessionSummary{}, err
	}
	if presence == nil {
		return summary, nil
	}
	if err := s.joinPresence(nest.ID, user.ID); err != nil {
		return SessionSummary{}, err
	}
	if _, err := s.upsertPresence(user, presence.State, presence.Reachability, &nest.ID); err != nil {
		return SessionSummary{}, err
	}
	s.events.publish(LiveUpdate{Type: "presence.changed", At: database.Now()})
	return summary, nil
}

// unregisteredListenerMemory is how long someone seen in a call without a seat is
// remembered, so leaving and connecting again does not start their notice over.
const unregisteredListenerMemory = 5 * time.Minute

// unregisteredListeners remembers who was connected to a call without a seat in its
// session. A client takes its seat moments after connecting, so once is ordinary.
type unregisteredListeners struct {
	mu   sync.Mutex
	seen map[string]time.Time
}

// again notes a sighting and says whether there was an earlier one.
func (u *unregisteredListeners) again(key string, now time.Time) bool {
	u.mu.Lock()
	defer u.mu.Unlock()
	if u.seen == nil {
		u.seen = map[string]time.Time{}
	}
	for other, at := range u.seen {
		if now.Sub(at) > unregisteredListenerMemory {
			delete(u.seen, other)
		}
	}
	_, before := u.seen[key]
	u.seen[key] = now
	return before
}

// seatConnectedListener makes sure nobody hears a call without being shown in it. The app
// takes its seat itself; a client that connects to LiveKit and never does is seated here
// the second time it is found, where everyone in the call can see it. It is seated, not
// removed: an honest client whose request was lost belongs in the call too.
func (s *Server) seatConnectedListener(nest Nest, userID string, now time.Time) (seated bool, err error) {
	seated, err = s.hasOpenNestActivity(userID, nest.ID)
	if err != nil || seated {
		return seated, err
	}
	if !s.unregistered.again(nest.ID+"|"+userID, now) {
		return true, nil
	}
	user, err := s.findUserByID(userID)
	if err != nil {
		return false, err
	}
	if _, err := s.joinActiveSession(nest, user); err != nil {
		if accessDenied(err) {
			return false, nil
		}
		return false, err
	}
	if err := s.joinPresence(nest.ID, userID); err != nil {
		log.Printf("livekit reconcile: presence of a seated listener: %v", err)
	}
	return true, nil
}

// touchNestActivity records that someone is still in a nest's call, without the client's
// own heartbeat.
func (s *Server) touchNestActivity(nestID, userID string) error {
	now := database.Now()
	_, presenceErr := s.db.Exec(
		`UPDATE nest_presence SET last_seen_at = ?, updated_at = ? WHERE user_id = ? AND nest_id = ? AND left_at IS NULL`,
		now, now, userID, nestID,
	)
	_, sessionErr := s.db.Exec(
		`UPDATE session_participants SET last_seen_at = ?, updated_at = ? WHERE user_id = ? AND nest_id = ? AND left_at IS NULL`,
		now, now, userID, nestID,
	)
	return errors.Join(presenceErr, sessionErr)
}

// outsideReportStore holds what each client reported about itself for people outside the
// call. The reports of one nest are guarded by that nest's occupancy lock (outsideLocks);
// the store's own lock covers only the map of nests.
type outsideReportStore struct {
	mu    sync.Mutex
	nests map[string]map[string]outsideReport
}

func (o *outsideReportStore) of(nestID string) map[string]outsideReport {
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.nests[nestID]
}

func (o *outsideReportStore) put(nestID, userID string, report outsideReport) {
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.nests == nil {
		o.nests = map[string]map[string]outsideReport{}
	}
	if o.nests[nestID] == nil {
		o.nests[nestID] = map[string]outsideReport{}
	}
	o.nests[nestID][userID] = report
}

func (o *outsideReportStore) forget(nestID, userID string) {
	o.mu.Lock()
	defer o.mu.Unlock()
	delete(o.nests[nestID], userID)
	if len(o.nests[nestID]) == 0 {
		delete(o.nests, nestID)
	}
}

func (o *outsideReportStore) drop(nestID string) {
	o.mu.Lock()
	defer o.mu.Unlock()
	delete(o.nests, nestID)
}

func (o *outsideReportStore) empty() bool {
	o.mu.Lock()
	defer o.mu.Unlock()
	return len(o.nests) == 0
}

