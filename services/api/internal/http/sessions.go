package http

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"sort"
	"time"

	"raven/services/api/internal/auth"
	"raven/services/api/internal/database"

	"github.com/gofiber/fiber/v2"
	"github.com/livekit/protocol/livekit"
)

type ParticipantSummary struct {
	outside     *OutsideParticipant
	UserID      string `json:"userId"`
	Username    string `json:"username"`
	DisplayName string `json:"displayName"`
	JoinedAt    string `json:"joinedAt"`
	// Away is "Back in a bit": a marker with no time or duration, by design.
	Away     bool `json:"away"`
	Deafened bool `json:"deafened"`
	// HandOrder is "I'd like to speak": 0 when the hand is down, otherwise the person's
	// place in line (1 is first). How long anyone has waited is never sent.
	HandOrder int `json:"handOrder"`
	// ServerMuted and ServerDeafened were set by a moderator, and the person cannot undo them.
	ServerMuted    bool `json:"serverMuted"`
	ServerDeafened bool `json:"serverDeafened"`
	// Place is where the person sits in the room's scene, empty when they stand. It is
	// cleared when they leave, so it says nothing about any earlier call.
	Place string `json:"place"`
	// ListenOnly is set for someone the owner's rules let listen here and not send anything.
	ListenOnly bool `json:"listenOnly,omitempty"`
}

type SessionSummary struct {
	ID                     string               `json:"id,omitempty"`
	NestID                 string               `json:"nestId"`
	StartedAt              string               `json:"startedAt,omitempty"`
	EndedAt                *string              `json:"endedAt,omitempty"`
	DurationSeconds        *int64               `json:"durationSeconds,omitempty"`
	Status                 string               `json:"status"`
	Participants           []ParticipantSummary `json:"participants"`
	ActiveParticipantCount *int                 `json:"activeParticipantCount,omitempty"`
	ScreenSharing          *bool                `json:"screenSharing,omitempty"`
}

type LauncherNest struct {
	Nest
	Active                  bool                 `json:"active"`
	ActiveParticipantCount  int                  `json:"activeParticipantCount"`
	CurrentParticipants     []ParticipantSummary `json:"currentParticipants"`
	CurrentSessionStartedAt *string              `json:"currentSessionStartedAt,omitempty"`
	CurrentSessionID        *string              `json:"currentSessionId,omitempty"`
	ScreenSharing           *bool                `json:"screenSharing,omitempty"`
}

type NestEvent struct {
	ID          string          `json:"id"`
	NestID      string          `json:"nestId"`
	SessionID   *string         `json:"sessionId,omitempty"`
	UserID      *string         `json:"userId,omitempty"`
	Username    *string         `json:"username,omitempty"`
	DisplayName *string         `json:"displayName,omitempty"`
	EventType   string          `json:"eventType"`
	Metadata    json.RawMessage `json:"metadata,omitempty"`
	CreatedAt   string          `json:"createdAt"`
}

type NestHistory struct {
	Sessions []SessionSummary `json:"sessions"`
	Events   []NestEvent      `json:"events"`
}

// staleNestActivityTimeout is how long a participant may go without a heartbeat before
// the server removes them from a Nest. Clients heartbeat every 5 seconds; the margin
// covers a brief network stall or a laptop waking up, which must not evict someone whose
// media is still connected.
const staleNestActivityTimeout = 45 * time.Second

// unansweredActivityTimeout applies instead while LiveKit cannot say whether they are
// still connected. Ending the call of someone who is in it is worse than showing someone
// who is gone a little longer, but not forever.
const unansweredActivityTimeout = 3 * time.Minute

func (s *Server) listLauncherNests(c *fiber.Ctx) error {
	if err := s.expireStaleNestActivity(); err != nil {
		return err
	}
	nests, err := s.launcherNestsForUser(currentUser(c).ID)
	if err != nil {
		return err
	}
	return c.JSON(fiber.Map{"nests": nests})
}

func (s *Server) launcherNestsForUser(userID string) ([]LauncherNest, error) {
	rows, err := s.db.Query(
		`SELECT `+nestColumns+`
		 FROM nests n
		 WHERE n.status = 'active' AND `+nestVisibleSQL("n")+`
		 ORDER BY n.last_activity_at DESC, n.created_at DESC`,
		nestVisibleArgs(userID)...,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	items := []LauncherNest{}
	for rows.Next() {
		nest, err := scanNest(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, LauncherNest{Nest: nest, CurrentParticipants: []ParticipantSummary{}})
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	rows.Close()
	nests := make([]*Nest, len(items))
	for i := range items {
		item := &items[i]
		nests[i] = &item.Nest
		var err error
		*item, err = s.launcherNestForUser(item.Nest, userID)
		if err != nil {
			return nil, err
		}
	}
	return items, s.showNestAccess(userID, nests...)
}

func (s *Server) launcherNestForUser(nest Nest, userID string) (LauncherNest, error) {
	defer s.outsideLocks.lock(nest.ID)()
	nest, err := s.findNest(nest.ID)
	if err != nil {
		return LauncherNest{}, err
	}
	item := LauncherNest{Nest: nest, CurrentParticipants: []ParticipantSummary{}}
	level, err := s.nestAccess(userID, nest)
	if err != nil || level < nestAccessMember {
		return item, err
	}
	summary, err := s.activeSessionForNest(nest.ID)
	if errors.Is(err, sql.ErrNoRows) {
		return item, nil
	}
	if err != nil {
		return item, err
	}
	item.Active = true
	item.ActiveParticipantCount = len(summary.Participants)
	visible := outsideView(nest, sessionHasViewer(summary, userID)).session(summary, s.outsideReports.of(nest.ID))
	item.CurrentParticipants = visible.Participants
	item.ScreenSharing = visible.ScreenSharing
	if visible.ID != "" {
		item.CurrentSessionID = &visible.ID
		item.CurrentSessionStartedAt = &visible.StartedAt
	}
	return item, nil
}

func (s *Server) activeSessionSummary(c *fiber.Ctx) error {
	if err := s.expireStaleNestActivity(); err != nil {
		return err
	}
	nestID := c.Params("id")
	if allowed, err := s.canSeeInsideNest(currentUser(c).ID, nestID); err != nil || !allowed {
		if err != nil {
			return err
		}
		return fiber.NewError(fiber.StatusForbidden, "not allowed to view this Nest")
	}
	summary, err := s.activeSessionForNest(nestID)
	if errors.Is(err, sql.ErrNoRows) {
		return c.JSON(fiber.Map{"session": nil})
	}
	if err != nil {
		return err
	}
	return s.replyWithSession(c, &summary)
}

func (s *Server) nestHistory(c *fiber.Ctx) error {
	nestID := c.Params("id")
	if allowed, err := s.canSeeInsideNest(currentUser(c).ID, nestID); err != nil || !allowed {
		if err != nil {
			return err
		}
		return fiber.NewError(fiber.StatusForbidden, "not allowed to view this Nest")
	}
	defer s.outsideLocks.lock(nestID)()
	viewerID := currentUser(c).ID
	sessions, err := s.sessionsForNest(nestID, viewerID)
	if err != nil {
		return err
	}
	events, err := s.eventsForNest(nestID, viewerID)
	if err != nil {
		return err
	}
	return c.JSON(NestHistory{Sessions: sessions, Events: events})
}

func (s *Server) joinNestPresence(c *fiber.Ctx) error {
	user := currentUser(c)
	nest, err := s.findNest(c.Params("id"))
	if err != nil {
		return err
	}
	if err := s.requireNestEntry(user, nest); err != nil {
		return err
	}
	if s.activeEntryHold(nest.ID, user.ID, time.Now()) != nil {
		return errEntryPending
	}
	if err := s.joinPresence(nest.ID, user.ID); err != nil {
		return err
	}
	return c.SendStatus(fiber.StatusNoContent)
}

func (s *Server) leaveNestPresence(c *fiber.Ctx) error {
	user := currentUser(c)
	nestID := c.Params("id")
	if err := s.leavePresence(nestID, user.ID, "left"); err != nil {
		return err
	}
	return c.SendStatus(fiber.StatusNoContent)
}

func (s *Server) archiveNest(c *fiber.Ctx) error {
	user := currentUser(c)
	nestID := c.Params("id")
	if ok, err := s.canModerate(user.ID, nestID); err != nil || !ok {
		if err != nil {
			return err
		}
		return fiber.NewError(fiber.StatusForbidden, "creator or moderator role required")
	}
	if err := s.archiveNestCore(nestID, user.ID); err != nil {
		return err
	}
	return c.SendStatus(fiber.StatusNoContent)
}

func (s *Server) joinCallSession(c *fiber.Ctx) error {
	user := currentUser(c)
	options, err := parseCallEntryOptions(c)
	if err != nil {
		return err
	}
	nest, err := s.findNest(c.Params("id"))
	if err != nil {
		return err
	}
	if err := s.requireNestEntry(user, nest); err != nil {
		return err
	}
	if s.activeEntryHold(nest.ID, user.ID, time.Now()) != nil {
		return errEntryPending
	}
	summary, err := s.registerInCall(nest, user, options.Presence)
	if err != nil {
		return err
	}
	return s.replyWithSession(c, &summary)
}

func (s *Server) leaveCallSession(c *fiber.Ctx) error {
	user := currentUser(c)
	nestID := c.Params("id")
	inside, err := s.canSeeInsideNest(user.ID, nestID)
	if err != nil {
		return err
	}
	summary, err := s.leaveActiveSession(nestID, user.ID, "left")
	if err != nil {
		return err
	}
	if !inside {
		summary = nil
	}
	// Port shares in the call end with the person who shared or used them.
	s.revalidateWorkshop(user.ID)
	return s.replyWithSession(c, summary)
}

// setCallState updates the caller's own "Back in a bit", deafened and raised-hand markers,
// and the place they sit in the room's scene.
// It never touches another person's row, and it writes no event log entry:
// these are live markers, not history (presence is consent, not telemetry).
func (s *Server) setCallState(c *fiber.Ctx) error {
	user := currentUser(c)
	nestID := c.Params("id")
	var body struct {
		Away     *bool `json:"away"`
		Deafened *bool `json:"deafened"`
		Hand     *bool `json:"hand"`
		// Place is a place id in the room's scene; "" stands up.
		Place   *string         `json:"place"`
		Outside *outsideSignals `json:"outside"`
	}
	if err := c.BodyParser(&body); err != nil {
		return fiber.NewError(fiber.StatusBadRequest, "invalid call state payload")
	}
	if inside, err := s.canSeeInsideNest(user.ID, nestID); err != nil || !inside {
		if err != nil {
			return err
		}
		return sql.ErrNoRows
	}
	if body.Outside != nil {
		if body.Away != nil || body.Deafened != nil || body.Hand != nil || body.Place != nil {
			return fiber.NewError(fiber.StatusBadRequest, "Send outside reports separately from call markers")
		}
		if err := s.requireJoinRooms(user); err != nil {
			return err
		}
		if err := s.applyOutsideReport(nestID, user.ID, *body.Outside, time.Now()); err != nil {
			return err
		}
		return c.SendStatus(fiber.StatusNoContent)
	}
	summary, changed, err := s.updateParticipantState(nestID, user.ID, participantStatePatch{Away: body.Away, Deafened: body.Deafened, Hand: body.Hand, Place: body.Place})
	if err != nil {
		return err
	}
	if changed {
		s.broadcastSessionUpdate(nestID, summary.ID, "participant.state")
	}
	return s.replyWithSession(c, &summary)
}

// participantStatePatch holds the markers a person sets for themselves; nil leaves one as it is.
type participantStatePatch struct {
	Away, Deafened, Hand *bool
	Place                *string
}

func (s *Server) updateParticipantState(nestID, userID string, patch participantStatePatch) (SessionSummary, bool, error) {
	now := database.Now()
	tx, err := s.db.Begin()
	if err != nil {
		return SessionSummary{}, false, err
	}
	defer tx.Rollback()
	var sessionID string
	var scene sql.NullString
	if err := tx.QueryRow(
		`SELECT ns.id, n.scene FROM nest_sessions ns JOIN nests n ON n.id = ns.nest_id WHERE ns.nest_id = ? AND ns.ended_at IS NULL`,
		nestID,
	).Scan(&sessionID, &scene); err != nil {
		return SessionSummary{}, false, err
	}
	var currentAway, currentDeafened bool
	var currentHand, currentPlace sql.NullString
	if err := tx.QueryRow(
		`SELECT away, deafened, hand_raised_at, place FROM session_participants WHERE session_id = ? AND user_id = ? AND left_at IS NULL`,
		sessionID, userID,
	).Scan(&currentAway, &currentDeafened, &currentHand, &currentPlace); err != nil {
		return SessionSummary{}, false, err
	}
	nextAway, nextDeafened, nextHand, nextPlace := currentAway, currentDeafened, currentHand, currentPlace
	if patch.Place != nil {
		place, err := normalizePlace(*patch.Place)
		if err != nil {
			return SessionSummary{}, false, err
		}
		if place != "" && !scene.Valid {
			return SessionSummary{}, false, fiber.NewError(fiber.StatusBadRequest, "This room has no scene to sit in")
		}
		nextPlace = sql.NullString{String: place, Valid: place != ""}
	}
	if patch.Away != nil {
		nextAway = *patch.Away
	}
	if patch.Deafened != nil {
		nextDeafened = *patch.Deafened
	}
	if patch.Hand != nil {
		if !*patch.Hand {
			nextHand = sql.NullString{}
		} else if !currentHand.Valid {
			// Raising a hand that is already up keeps its place in line.
			nextHand = sql.NullString{String: now, Valid: true}
		}
	}
	// Someone who stepped away is not waiting to speak. They keep their seat.
	if nextAway && !currentAway {
		nextHand = sql.NullString{}
	}
	changed := nextAway != currentAway || nextDeafened != currentDeafened || nextHand.Valid != currentHand.Valid || nextPlace != currentPlace
	if changed {
		if _, err := tx.Exec(
			`UPDATE session_participants SET away = ?, deafened = ?, hand_raised_at = ?, place = ?, updated_at = ? WHERE session_id = ? AND user_id = ? AND left_at IS NULL`,
			nextAway, nextDeafened, nextHand, nextPlace, now, sessionID, userID,
		); err != nil {
			if nextPlace.Valid && nextPlace != currentPlace && database.IsUniqueViolation(err) {
				return SessionSummary{}, false, errPlaceTaken
			}
			return SessionSummary{}, false, err
		}
	}
	if err := tx.Commit(); err != nil {
		return SessionSummary{}, false, err
	}
	summary, err := s.activeSessionForNest(nestID)
	if err != nil {
		return SessionSummary{}, false, err
	}
	return summary, changed, nil
}

func (s *Server) disconnectFromNest(c *fiber.Ctx) error {
	user := currentUser(c)
	nestID := c.Params("id")
	inside, err := s.canSeeInsideNest(user.ID, nestID)
	if err != nil {
		return err
	}
	summary, err := s.disconnectUserFromNest(nestID, user.ID, "disconnected", true)
	if err != nil {
		return err
	}
	if !inside {
		summary = nil
	}
	return s.replyWithSession(c, summary)
}

func (s *Server) disconnectUserFromNest(nestID, userID, status string, leaveMembership bool) (*SessionSummary, error) {
	_ = s.leavePresence(nestID, userID, status)
	summary, err := s.leaveActiveSession(nestID, userID, status)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	s.revalidateWorkshop(userID)

	now := database.Now()
	if leaveMembership {
		if _, err := s.db.Exec(
			`UPDATE nest_members SET state = 'left', left_at = ?, updated_at = ? WHERE nest_id = ? AND user_id = ? AND state = 'joined'`,
			now, now, nestID, userID,
		); err != nil {
			return nil, err
		}
	}
	if _, err := s.db.Exec(
		`UPDATE user_presence
		 SET state = CASE WHEN state = 'in_nest' THEN 'available' ELSE state END,
		     active_nest_id = NULL,
		     updated_at = ?
		 WHERE user_id = ? AND active_nest_id = ?`,
		now, userID, nestID,
	); err != nil {
		return nil, err
	}
	_ = s.appendEvent(nestID, "", userID, "user.disconnected", nil)
	s.broadcastNestUpdate(nestID, "user.disconnected")
	return summary, nil
}

func (s *Server) heartbeatNestActivity(userID, nestID string) error {
	if err := s.touchNestActivity(nestID, userID); err != nil {
		return err
	}
	s.reapplyVoiceLimits(nestID, userID)
	return nil
}

// hasOpenNestActivity reports whether the user is still recorded as a live participant
// of the Nest's current session.
func (s *Server) hasOpenNestActivity(userID, nestID string) (bool, error) {
	var count int
	err := s.db.QueryRow(
		`SELECT COUNT(*) FROM session_participants WHERE user_id = ? AND nest_id = ? AND left_at IS NULL`,
		userID, nestID,
	).Scan(&count)
	return count > 0, err
}

type staleUser struct {
	nestID string
	userID string
}

// staleCheckTimeout bounds asking LiveKit about people the API has not heard from.
const staleCheckTimeout = 2 * time.Second

// connectedAmong says which of these people still have a live connection in their call,
// and which nests' calls LiveKit could not be asked about.
func (s *Server) connectedAmong(stale []staleUser) (connected map[staleUser]bool, unanswered map[string]bool) {
	connected, unanswered = map[staleUser]bool{}, map[string]bool{}
	if len(stale) == 0 || s.listLiveKitParticipants == nil {
		return connected, unanswered
	}
	nests := map[string]bool{}
	for _, item := range stale {
		nests[item.nestID] = true
	}
	ctx, cancel := context.WithTimeout(context.Background(), staleCheckTimeout)
	defer cancel()
	for nestID := range nests {
		participants, err := s.listLiveKitParticipants(ctx, liveKitSessionName(nestID))
		if err != nil {
			if !liveKitNotFound(err) {
				unanswered[nestID] = true
			}
			continue
		}
		for _, participant := range participants {
			if participant == nil || participant.State != livekit.ParticipantInfo_ACTIVE || participant.Permission.GetHidden() {
				continue
			}
			userID, _ := splitParticipantIdentity(participant.Identity)
			connected[staleUser{nestID, userID}] = true
		}
	}
	return connected, unanswered
}

func (s *Server) expireStaleNestActivity() error {
	rows, err := s.db.Query(
		`SELECT nest_id, user_id, MAX(last_seen_at)
		 FROM (
		 	SELECT nest_id, user_id, last_seen_at FROM nest_presence WHERE left_at IS NULL
		 	UNION ALL
		 	SELECT nest_id, user_id, last_seen_at FROM session_participants WHERE left_at IS NULL
		 ) AS activity
		 GROUP BY nest_id, user_id`,
	)
	if err != nil {
		return err
	}
	stale := []staleUser{}
	now := time.Now().UTC()
	cutoff := now.Add(-staleNestActivityTimeout)
	// Those silent so long that not knowing no longer keeps them in the call.
	overdue := map[staleUser]bool{}
	for rows.Next() {
		var nestID, userID, lastSeenRaw string
		if err := rows.Scan(&nestID, &userID, &lastSeenRaw); err != nil {
			rows.Close()
			return err
		}
		lastSeen, err := time.Parse(time.RFC3339Nano, lastSeenRaw)
		if err != nil || lastSeen.Before(cutoff) {
			item := staleUser{nestID: nestID, userID: userID}
			stale = append(stale, item)
			overdue[item] = err != nil || lastSeen.Before(now.Add(-unansweredActivityTimeout))
		}
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return err
	}
	rows.Close()

	connected, unanswered := s.connectedAmong(stale)
	for _, item := range stale {
		if connected[item] {
			// The API has not heard from them, but their voice is still in the call: a
			// blocked or slow path to the API says nothing about the call itself.
			if err := s.touchNestActivity(item.nestID, item.userID); err != nil {
				return err
			}
			continue
		}
		if unanswered[item.nestID] && !overdue[item] {
			continue
		}
		if _, err := s.disconnectUserFromNest(item.nestID, item.userID, "disconnected", true); err != nil {
			return err
		}
	}
	return nil
}

func (s *Server) requireJoinedMember(nestID, userID string) (bool, error) {
	state, _, err := s.membershipState(nestID, userID)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	return state == "joined", err
}

func (s *Server) joinPresence(nestID, userID string) error {
	now := database.Now()
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	res, err := tx.Exec(`UPDATE nest_presence SET last_seen_at = ?, status = 'active', updated_at = ? WHERE nest_id = ? AND user_id = ? AND left_at IS NULL`, now, now, nestID, userID)
	if err != nil {
		return err
	}
	if count, _ := res.RowsAffected(); count == 0 {
		if _, err := tx.Exec(
			`INSERT INTO nest_presence (id, nest_id, user_id, joined_at, last_seen_at, status, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`,
			auth.NewID(), nestID, userID, now, now, now, now,
		); err != nil {
			return err
		}
		if err := s.appendEventTx(tx, nestID, "", userID, "user.joined_nest", nil); err != nil {
			return err
		}
	}
	if err := touchNestTx(tx, nestID, now); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	s.broadcastNestUpdate(nestID, "presence.changed")
	return nil
}

func (s *Server) leavePresence(nestID, userID, status string) error {
	now := database.Now()
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	res, err := tx.Exec(`UPDATE nest_presence SET left_at = ?, last_seen_at = ?, status = ?, updated_at = ? WHERE nest_id = ? AND user_id = ? AND left_at IS NULL`, now, now, status, now, nestID, userID)
	if err != nil {
		return err
	}
	eventType := "user.left_nest"
	if status == "disconnected" {
		eventType = "user.disconnected"
	}
	if count, _ := res.RowsAffected(); count > 0 {
		if err := s.appendEventTx(tx, nestID, "", userID, eventType, nil); err != nil {
			return err
		}
		if err := touchNestTx(tx, nestID, now); err != nil {
			return err
		}
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	s.broadcastNestUpdate(nestID, "presence.changed")
	return nil
}

func (s *Server) joinActiveSession(nest Nest, user User) (SessionSummary, error) {
	defer s.outsideLocks.lock(nest.ID)()
	nest, err := s.findNest(nest.ID)
	if err != nil {
		return SessionSummary{}, err
	}
	if nest.Status != "active" {
		return SessionSummary{}, fiber.NewError(fiber.StatusGone, "Nest is no longer active")
	}
	now := database.Now()
	tx, err := s.db.Begin()
	if err != nil {
		return SessionSummary{}, err
	}
	defer tx.Rollback()
	sessionID, started := "", false
	err = tx.QueryRow(`SELECT id FROM nest_sessions WHERE nest_id = ? AND ended_at IS NULL`, nest.ID).Scan(&sessionID)
	if errors.Is(err, sql.ErrNoRows) {
		if err := applyOutsidePending(tx, nest.ID); err != nil {
			return SessionSummary{}, err
		}
		sessionID = auth.NewID()
		started = true
		if _, err := tx.Exec(
			`INSERT INTO nest_sessions (id, nest_id, started_at, status, created_at, updated_at)
			 VALUES (?, ?, ?, 'active', ?, ?)`,
			sessionID, nest.ID, now, now, now,
		); err != nil {
			return SessionSummary{}, err
		}
		if err := s.appendEventTx(tx, nest.ID, sessionID, user.ID, "session.started", nil); err != nil {
			return SessionSummary{}, err
		}
	} else if err != nil {
		return SessionSummary{}, err
	}
	res, err := tx.Exec(`UPDATE session_participants SET last_seen_at = ?, status = 'active', updated_at = ? WHERE session_id = ? AND user_id = ? AND left_at IS NULL`, now, now, sessionID, user.ID)
	if err != nil {
		return SessionSummary{}, err
	}
	count, err := res.RowsAffected()
	if err != nil {
		return SessionSummary{}, err
	}
	joined := count == 0
	if joined {
		if err := s.enterThroughDoorTx(tx, user.ID, nest); err != nil {
			return SessionSummary{}, err
		}
		if _, err := tx.Exec(
			`INSERT INTO session_participants (id, session_id, nest_id, user_id, joined_at, last_seen_at, status, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
			auth.NewID(), sessionID, nest.ID, user.ID, now, now, now, now,
		); err != nil {
			return SessionSummary{}, err
		}
		if err := s.appendEventTx(tx, nest.ID, sessionID, user.ID, "user.joined_session", nil); err != nil {
			return SessionSummary{}, err
		}
	}
	if err := touchNestTx(tx, nest.ID, now); err != nil {
		return SessionSummary{}, err
	}
	if _, err := tx.Exec(`UPDATE nests SET lifecycle_state = 'active', empty_since = NULL, expires_at = NULL, updated_at = ?, last_activity_at = ? WHERE id = ? AND status = 'active'`, now, now, nest.ID); err != nil {
		return SessionSummary{}, err
	}
	if err := tx.Commit(); err != nil {
		return SessionSummary{}, err
	}
	summary, err := s.activeSessionForNest(nest.ID)
	if err != nil {
		return SessionSummary{}, err
	}
	if started {
		s.broadcastSessionUpdate(nest.ID, sessionID, "session.started")
	}
	if joined {
		s.broadcastSessionUpdate(nest.ID, sessionID, "session.changed")
	}
	return summary, nil
}

func (s *Server) leaveActiveSession(nestID, userID, status string) (*SessionSummary, error) {
	defer s.outsideLocks.lock(nestID)()
	now := database.Now()
	tx, err := s.db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	var sessionID, startedAt string
	if err := tx.QueryRow(`SELECT id, started_at FROM nest_sessions WHERE nest_id = ? AND ended_at IS NULL`, nestID).Scan(&sessionID, &startedAt); err != nil {
		return nil, err
	}
	res, err := tx.Exec(`UPDATE session_participants SET left_at = ?, last_seen_at = ?, status = ?, hand_raised_at = NULL, place = NULL, updated_at = ? WHERE session_id = ? AND user_id = ? AND left_at IS NULL`, now, now, status, now, sessionID, userID)
	if err != nil {
		return nil, err
	}
	count, err := res.RowsAffected()
	if err != nil {
		return nil, err
	}
	if count == 0 {
		if err := tx.Rollback(); err != nil {
			return nil, err
		}
		summary, err := s.activeSessionForNest(nestID)
		return &summary, err
	}
	eventType := "user.left_session"
	if status == "disconnected" {
		eventType = "user.disconnected"
	}
	if err := s.appendEventTx(tx, nestID, sessionID, userID, eventType, nil); err != nil {
		return nil, err
	}
	var activeCount int
	if err := tx.QueryRow(`SELECT COUNT(*) FROM session_participants WHERE session_id = ? AND left_at IS NULL`, sessionID).Scan(&activeCount); err != nil {
		return nil, err
	}
	if activeCount == 0 {
		if err := applyOutsidePending(tx, nestID); err != nil {
			return nil, err
		}
		duration := durationSeconds(startedAt, now)
		if _, err := tx.Exec(`UPDATE nest_sessions SET ended_at = ?, duration_seconds = ?, status = 'ended', updated_at = ? WHERE id = ?`, now, duration, now, sessionID); err != nil {
			return nil, err
		}
		if err := s.appendEventTx(tx, nestID, sessionID, userID, "session.ended", map[string]any{"durationSeconds": duration}); err != nil {
			return nil, err
		}
		var nestType, nestStatus string
		if err := tx.QueryRow(`SELECT type, status FROM nests WHERE id = ?`, nestID).Scan(&nestType, &nestStatus); err != nil {
			return nil, err
		}
		if nestType == "temporary" && nestStatus == "active" {
			expiresAt := temporaryNestExpiryFrom(now)
			if _, err := tx.Exec(`UPDATE nests SET lifecycle_state = 'empty', empty_since = ?, expires_at = ?, updated_at = ?, last_activity_at = ? WHERE id = ?`, now, expiresAt, now, now, nestID); err != nil {
				return nil, err
			}
			if err := s.appendEventTx(tx, nestID, sessionID, userID, "nest.empty", map[string]any{"expiresAt": expiresAt}); err != nil {
				return nil, err
			}
		} else if nestStatus == "active" {
			if _, err := tx.Exec(`UPDATE nests SET lifecycle_state = 'empty', empty_since = ?, expires_at = NULL, updated_at = ?, last_activity_at = ? WHERE id = ?`, now, now, now, nestID); err != nil {
				return nil, err
			}
			if err := s.appendEventTx(tx, nestID, sessionID, userID, "nest.empty", nil); err != nil {
				return nil, err
			}
		}
	} else if err := touchNestTx(tx, nestID, now); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	s.outsideReports.forget(nestID, userID)
	if activeCount == 0 {
		s.broadcastSessionUpdate(nestID, "", "session.ended")
		s.broadcastNestUpdate(nestID, "nest.changed")
		return nil, nil
	}
	summary, err := s.activeSessionForNest(nestID)
	if err != nil {
		return nil, err
	}
	s.broadcastSessionUpdate(nestID, sessionID, "session.changed")
	return &summary, nil
}

func (s *Server) activeSessionForNest(nestID string) (SessionSummary, error) {
	var summary SessionSummary
	var endedAt sql.NullString
	var duration sql.NullInt64
	err := s.db.QueryRow(
		`SELECT id, nest_id, started_at, ended_at, duration_seconds, status
		 FROM nest_sessions WHERE nest_id = ? AND ended_at IS NULL`,
		nestID,
	).Scan(&summary.ID, &summary.NestID, &summary.StartedAt, &endedAt, &duration, &summary.Status)
	if err != nil {
		return SessionSummary{}, err
	}
	summary.EndedAt = nullStringPtr(endedAt)
	if duration.Valid {
		summary.DurationSeconds = &duration.Int64
	}
	participants, err := s.activeParticipants(summary.ID)
	if err != nil {
		return SessionSummary{}, err
	}
	summary.Participants = participants
	return summary, nil
}

func (s *Server) sessionsForNest(nestID, viewerID string) ([]SessionSummary, error) {
	rows, err := s.db.Query(
		`SELECT id, nest_id, started_at, ended_at, duration_seconds, status
		 FROM nest_sessions ns WHERE nest_id = ? AND
		  EXISTS (
		    SELECT 1 FROM session_participants me WHERE me.session_id = ns.id AND me.user_id = ?
		      AND (ns.ended_at IS NOT NULL OR me.left_at IS NULL)
		  )
		 ORDER BY started_at DESC LIMIT 50`,
		nestID, viewerID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	sessions := []SessionSummary{}
	for rows.Next() {
		var summary SessionSummary
		var endedAt sql.NullString
		var duration sql.NullInt64
		if err := rows.Scan(&summary.ID, &summary.NestID, &summary.StartedAt, &endedAt, &duration, &summary.Status); err != nil {
			return nil, err
		}
		summary.EndedAt = nullStringPtr(endedAt)
		if duration.Valid {
			summary.DurationSeconds = &duration.Int64
		}
		// This history contains session records. The live roster is fetched through
		// the session endpoint, where current visibility and reports are applied.
		summary.Participants = []ParticipantSummary{}
		sessions = append(sessions, summary)
	}
	return sessions, rows.Err()
}

func (s *Server) activeParticipants(sessionID string) ([]ParticipantSummary, error) {
	rows, err := s.db.Query(
		`SELECT u.id, u.username, `+spaceNameSQL("tm", "up", "u")+`, sp.joined_at, sp.away, sp.deafened, sp.hand_raised_at, COALESCE(sp.place, ''),
		        COALESCE(CASE WHEN n.tree_id IS NOT NULL AND n.type = 'persistent' THEN tm.server_muted ELSE nm.server_muted END, FALSE),
		        COALESCE(CASE WHEN n.tree_id IS NOT NULL AND n.type = 'persistent' THEN tm.server_deafened ELSE nm.server_deafened END, FALSE),
		        COALESCE(CASE WHEN n.tree_id IS NOT NULL AND n.type = 'persistent' THEN `+listenOnlySQL("tm", "n.id")+` END, FALSE)
		 FROM session_participants sp
		 JOIN users u ON u.id = sp.user_id
		 JOIN nest_sessions ns ON ns.id = sp.session_id
		 JOIN nests n ON n.id = ns.nest_id
		 LEFT JOIN tree_members tm ON tm.tree_id = n.tree_id AND tm.user_id = sp.user_id
		 LEFT JOIN nest_members nm ON nm.nest_id = n.id AND nm.user_id = sp.user_id
		 LEFT JOIN user_preferences up ON up.user_id = u.id
		 WHERE sp.session_id = ? AND sp.left_at IS NULL
		 ORDER BY sp.joined_at, u.username`,
		database.Now(), sessionID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	participants := []ParticipantSummary{}
	raisedAt := []sql.NullString{}
	for rows.Next() {
		var participant ParticipantSummary
		var handRaisedAt sql.NullString
		if err := rows.Scan(&participant.UserID, &participant.Username, &participant.DisplayName, &participant.JoinedAt, &participant.Away, &participant.Deafened, &handRaisedAt, &participant.Place, &participant.ServerMuted, &participant.ServerDeafened, &participant.ListenOnly); err != nil {
			return nil, err
		}
		participants = append(participants, participant)
		raisedAt = append(raisedAt, handRaisedAt)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	assignHandOrder(participants, raisedAt)
	return participants, nil
}

func (s *Server) eventsForNest(nestID, viewerID string) ([]NestEvent, error) {
	rows, err := s.db.Query(
		`SELECT el.id, el.nest_id, el.session_id, el.user_id, u.username, `+spaceNameSQL("tm", "up", "u")+`, el.event_type, el.metadata_json, el.created_at
		 FROM nest_event_log el
		 LEFT JOIN users u ON u.id = el.user_id
		 LEFT JOIN nests en ON en.id = el.nest_id
		 LEFT JOIN tree_members tm ON tm.tree_id = en.tree_id AND tm.user_id = el.user_id
		 LEFT JOIN user_preferences up ON up.user_id = u.id
		 WHERE el.nest_id = ? AND EXISTS (
		   SELECT 1 FROM nest_sessions ns JOIN session_participants me ON me.session_id = ns.id
		   WHERE ns.id = el.session_id AND me.user_id = ?
		     AND (ns.ended_at IS NOT NULL OR me.left_at IS NULL)
		     AND (el.user_id = me.user_id OR
		          (el.created_at >= me.joined_at AND (me.left_at IS NULL OR el.created_at <= me.left_at)))
		 )
		 ORDER BY el.created_at DESC LIMIT 200`,
		nestID, viewerID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	events := []NestEvent{}
	for rows.Next() {
		var event NestEvent
		var sessionID, userID, username, displayName, metadata sql.NullString
		if err := rows.Scan(&event.ID, &event.NestID, &sessionID, &userID, &username, &displayName, &event.EventType, &metadata, &event.CreatedAt); err != nil {
			return nil, err
		}
		event.SessionID = nullStringPtr(sessionID)
		event.UserID = nullStringPtr(userID)
		event.Username = nullStringPtr(username)
		event.DisplayName = nullStringPtr(displayName)
		if metadata.Valid {
			event.Metadata = json.RawMessage(metadata.String)
		}
		events = append(events, event)
	}
	return events, rows.Err()
}

func (s *Server) appendEventTx(tx *database.Tx, nestID, sessionID, userID, eventType string, metadata map[string]any) error {
	now := database.Now()
	var raw *string
	if metadata != nil {
		bytes, err := json.Marshal(metadata)
		if err != nil {
			return err
		}
		value := string(bytes)
		raw = &value
	}
	_, err := tx.Exec(
		`INSERT INTO nest_event_log (id, nest_id, session_id, user_id, event_type, metadata_json, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?)`,
		auth.NewID(), nestID, nullableString(sessionID), nullableString(userID), eventType, raw, now,
	)
	return err
}

func touchNestTx(tx *database.Tx, nestID, now string) error {
	_, err := tx.Exec(`UPDATE nests SET updated_at = ?, last_activity_at = ? WHERE id = ?`, now, now, nestID)
	return err
}

func durationSeconds(start, end string) int64 {
	startedAt, err := time.Parse(time.RFC3339Nano, start)
	if err != nil {
		return 0
	}
	endedAt, err := time.Parse(time.RFC3339Nano, end)
	if err != nil {
		return 0
	}
	seconds := int64(endedAt.Sub(startedAt).Seconds())
	if seconds < 0 {
		return 0
	}
	return seconds
}

// assignHandOrder turns raised-hand times into places in line, so the times stay on the server.
func assignHandOrder(participants []ParticipantSummary, raisedAt []sql.NullString) {
	raised := []int{}
	for i, at := range raisedAt {
		if at.Valid {
			raised = append(raised, i)
		}
	}
	// RFC3339Nano drops trailing zeros, so the strings do not sort as times.
	when := func(i int) time.Time {
		at, _ := time.Parse(time.RFC3339Nano, raisedAt[i].String)
		return at
	}
	sort.SliceStable(raised, func(a, b int) bool { return when(raised[a]).Before(when(raised[b])) })
	for place, i := range raised {
		participants[i].HandOrder = place + 1
	}
}
