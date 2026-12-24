package http

import (
	"context"
	"log"
	"sync/atomic"
	"time"

	"raven/services/api/internal/auth"
	"raven/services/api/internal/database"

	"github.com/gofiber/fiber/v2"
	"github.com/livekit/protocol/livekit"
)

const (
	entryHoldTTL         = time.Minute
	entryNoticeTolerance = time.Second
)

var (
	errEntryPending = fiber.NewError(fiber.StatusConflict, "This call entry needs a fresh connection.")
	errEntryNotice  = fiber.NewError(fiber.StatusConflict, "Wait for the call's entry notice before joining.")
)

type entryHoldKey struct {
	nestID string
	userID string
}

// The nest's entry lock protects the announcement fields. The expiry is immutable.
type entryHold struct {
	id          string
	expiresAt   time.Time
	announcedAt time.Time
	recipients  []string
	opened      atomic.Bool
}

func (s *Server) activeEntryHold(nestID, userID string, now time.Time) *entryHold {
	value, ok := s.entryHolds.Load(entryHoldKey{nestID, userID})
	if !ok {
		return nil
	}
	hold := value.(*entryHold)
	if hold.opened.Load() || !now.Before(hold.expiresAt) {
		return nil
	}
	return hold
}

func (s *Server) expireEntryHolds(now time.Time) {
	s.entryHolds.Range(func(key, value any) bool {
		hold := value.(*entryHold)
		if !now.Before(hold.expiresAt) {
			s.entryHolds.CompareAndDelete(key, hold)
		}
		return true
	})
}

func belongsToEntryHold(participant *livekit.ParticipantInfo, hold *entryHold) bool {
	permission := participant.Permission
	return hold != nil && permission.GetHidden() &&
		!permission.CanPublish && !permission.CanSubscribe && !permission.CanPublishData &&
		!permission.CanUpdateMetadata && participant.Attributes[auth.LiveKitHoldAttribute] == hold.id
}

func (s *Server) heldEntryParticipants(ctx context.Context, room, userID string, hold *entryHold, withVideo bool) ([]*livekit.ParticipantInfo, []string, error) {
	participants, err := s.listLiveKitParticipants(ctx, room)
	if err != nil {
		if liveKitNotFound(err) {
			return nil, nil, errEntryPending
		}
		return nil, nil, err
	}

	// Audio goes last: older clients' presence cues are based on the #audio arrival.
	identities := []string{userID, videoParticipantIdentity(userID), audioParticipantIdentity(userID)}
	held := make([]*livekit.ParticipantInfo, len(identities))
	var occupants []string
	for _, participant := range participants {
		if participant == nil || participant.Kind != livekit.ParticipantInfo_STANDARD || participant.State != livekit.ParticipantInfo_ACTIVE {
			continue
		}
		id, _ := splitParticipantIdentity(participant.Identity)
		if id != userID {
			if !participant.Permission.GetHidden() {
				occupants = append(occupants, id)
			}
			continue
		}
		if !belongsToEntryHold(participant, hold) {
			continue
		}
		for i, identity := range identities {
			if participant.Identity == identity {
				held[i] = participant
			}
		}
	}
	if !withVideo {
		// Voice enters alone. Video connections still being made are not opened with it:
		// the client replaces them once it is in.
		held = held[len(held)-1:]
	}
	for _, participant := range held {
		if participant == nil {
			return nil, nil, errEntryPending
		}
	}
	return held, occupants, nil
}

func (s *Server) heldEntryOccupants(nestID, userID string, connected []string) ([]string, error) {
	registered, err := s.nestOccupantIDs(nestID, userID)
	if err != nil {
		return nil, err
	}
	// Include people whose LiveKit connection is open while session registration is in flight.
	seen := make(map[string]bool)
	var occupants []string
	for _, id := range append(registered, connected...) {
		if !seen[id] {
			seen[id] = true
			occupants = append(occupants, id)
		}
	}
	return occupants, nil
}

func (s *Server) announceHeldEntry(c *fiber.Ctx) error {
	user := currentUser(c)
	options, err := parseCallEntryOptions(c)
	if err != nil {
		return err
	}
	nestID := c.Params("id")
	unlock := s.entryLocks.lock(nestID)
	defer unlock()
	nest, err := s.findNest(nestID)
	if err != nil {
		return err
	}
	if err := s.requireNestEntry(user, nest); err != nil {
		return err
	}
	hold := s.activeEntryHold(nestID, user.ID, time.Now())
	if hold == nil {
		return errEntryPending
	}
	ctx, cancel := context.WithTimeout(c.UserContext(), liveKitCallTimeout)
	defer cancel()
	// A client can finish its handshake just ahead of LiveKit's ACTIVE update.
	// Give the SFU a short window to confirm all roles before sending any notice.
	readyBy := time.Now().Add(time.Second)
	var connected []string
	for {
		_, connected, err = s.heldEntryParticipants(ctx, liveKitSessionName(nestID), user.ID, hold, options.withVideo())
		if err == nil {
			break
		}
		if err != errEntryPending || !time.Now().Before(readyBy) {
			return err
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(40 * time.Millisecond):
		}
	}
	occupants, err := s.heldEntryOccupants(nestID, user.ID, connected)
	if err != nil {
		return err
	}
	now := time.Now()
	if !now.Before(hold.expiresAt) {
		return errEntryPending
	}
	hold.announcedAt = now
	hold.recipients = occupants
	s.publishHeldEntryNotice("nest.entering", nestID, user, occupants)
	return c.JSON(fiber.Map{"notified": len(occupants), "delaySeconds": nestEntryDelaySeconds})
}

func (s *Server) publishHeldEntryNotice(kind, nestID string, user User, recipients []string) {
	s.events.publishTo(LiveUpdate{
		Type: kind, NestID: nestID, ActorID: user.ID, ActorName: user.DisplayName, At: database.Now(),
	}, recipients)
}

func (s *Server) cancelHeldEntry(c *fiber.Ctx) error {
	user := currentUser(c)
	nestID := c.Params("id")
	unlock := s.entryLocks.lock(nestID)
	defer unlock()
	value, ok := s.entryHolds.LoadAndDelete(entryHoldKey{nestID, user.ID})
	if ok {
		hold := value.(*entryHold)
		s.publishHeldEntryNotice("nest.entering.cancelled", nestID, user, hold.recipients)
	}
	// The native client closes its own connections. Reconcile removes any hidden
	// participants left behind, even after the API has restarted.
	return c.SendStatus(fiber.StatusNoContent)
}

// openNestEntry lets a held entry into the call. A client that sends its presence is
// registered in the same request and gets the session back; otherwise it registers itself
// afterwards, and the answer is empty.
func (s *Server) openNestEntry(c *fiber.Ctx) error {
	user := currentUser(c)
	options, err := parseCallEntryOptions(c)
	if err != nil {
		return err
	}
	nestID := c.Params("id")
	unlock := s.entryLocks.lock(nestID)
	defer unlock()

	nest, err := s.findNest(nestID)
	if err != nil {
		return err
	}
	if err := s.requireNestEntry(user, nest); err != nil {
		return err
	}
	hold := s.activeEntryHold(nestID, user.ID, time.Now())
	if hold == nil {
		if options.Presence != nil && s.entryOpened(nestID, user.ID, time.Now()) {
			// The answer to the first request was lost on the way and the client asked
			// again. Its connections are open; seating them twice changes nothing.
			return s.finishNestEntry(c, nest, user, options)
		}
		return errEntryPending
	}
	room := liveKitSessionName(nestID)
	ctx, cancel := context.WithTimeout(c.UserContext(), liveKitCallTimeout)
	defer cancel()
	held, connected, err := s.heldEntryParticipants(ctx, room, user.ID, hold, options.withVideo())
	if err != nil {
		return err
	}
	occupants, err := s.heldEntryOccupants(nestID, user.ID, connected)
	if err != nil {
		return err
	}
	now := time.Now()
	if !now.Before(hold.expiresAt) {
		return errEntryPending
	}
	if len(occupants) != 0 && (len(hold.recipients) == 0 ||
		now.Before(hold.announcedAt.Add(nestEntryDelaySeconds*time.Second-entryNoticeTolerance))) {
		return errEntryNotice
	}
	// Recheck after fetching participants. A door, access change, or removal can land
	// while the client is counting down or while LiveKit answers.
	nest, err = s.findNest(nestID)
	if err != nil {
		return err
	}
	if err := s.requireNestEntry(user, nest); err != nil {
		return err
	}
	unlockVoice := s.entryVoiceLocks.lock(user.ID)
	defer unlockVoice()
	limits, err := s.voiceLimitsOf(nest, user.ID)
	if err != nil {
		return err
	}
	for _, participant := range held {
		_, kind := splitParticipantIdentity(participant.Identity)
		opened, err := s.updateLiveKitEntry(ctx, &livekit.UpdateParticipantRequest{
			Room:       room,
			Identity:   participant.Identity,
			Permission: auth.CallGrantsFor(kind, limits).Permission(),
			Attributes: map[string]string{auth.LiveKitHoldAttribute: ""},
		})
		if err != nil || opened.GetSid() != participant.Sid || opened.GetPermission().GetHidden() {
			// The RPC may have succeeded remotely before failing here. Remove all
			// three so a partial open cannot leave any live media behind.
			s.entryHolds.Delete(entryHoldKey{nestID, user.ID})
			for _, p := range held {
				s.removeParticipant(room, p.Identity)
			}
			s.publishHeldEntryNotice("nest.entering.cancelled", nestID, user, hold.recipients)
			if err != nil {
				log.Printf("livekit: open entry for %s: %v", room, err)
			}
			return fiber.NewError(fiber.StatusBadGateway, "Could not open this call.")
		}
	}
	// Retain the original audience until expiry so a failure during session or
	// native media registration can still withdraw the notice.
	hold.opened.Store(true)
	return s.finishNestEntry(c, nest, user, options)
}

func (s *Server) finishNestEntry(c *fiber.Ctx, nest Nest, user User, options callEntryOptions) error {
	if options.Presence == nil {
		return c.SendStatus(fiber.StatusNoContent)
	}
	summary, err := s.registerInCall(nest, user, options.Presence)
	if err != nil {
		return err
	}
	return s.replyWithSession(c, &summary)
}

// entryOpened says whether this person's latest hold was opened and has not expired.
func (s *Server) entryOpened(nestID, userID string, now time.Time) bool {
	value, ok := s.entryHolds.Load(entryHoldKey{nestID, userID})
	if !ok {
		return false
	}
	hold := value.(*entryHold)
	return hold.opened.Load() && now.Before(hold.expiresAt)
}
