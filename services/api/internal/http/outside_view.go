package http

import (
	"cmp"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"time"

	"raven/services/api/internal/database"

	"github.com/gofiber/fiber/v2"
)

type OutsideSettings struct {
	Names    bool `json:"names"`
	Speaking bool `json:"speaking"`
	Muted    bool `json:"muted"`
	Camera   bool `json:"camera"`
	Screen   bool `json:"screen"`
}

const (
	outsideNames = 1 << iota
	outsideSpeaking
	outsideMuted
	outsideCamera
	outsideScreen
)

func outsideSettings(mask int) OutsideSettings {
	names := mask&outsideNames != 0
	return OutsideSettings{
		Names: names, Speaking: names && mask&outsideSpeaking != 0,
		Muted: names && mask&outsideMuted != 0, Camera: names && mask&outsideCamera != 0,
		Screen: mask&outsideScreen != 0,
	}
}

func (settings OutsideSettings) mask() int {
	mask := 0
	for i, flag := range [...]bool{settings.Names, settings.Speaking, settings.Muted, settings.Camera, settings.Screen} {
		if flag {
			mask |= 1 << i
		}
	}
	return mask
}

type OutsideParticipant struct {
	UserID      string `json:"userId"`
	DisplayName string `json:"displayName"`
	JoinedAt    string `json:"joinedAt"`
	Speaking    *bool  `json:"speaking,omitempty"`
	Muted       *bool  `json:"muted,omitempty"`
	Camera      *bool  `json:"camera,omitempty"`
	Screen      *bool  `json:"screen,omitempty"`
}

type outsideVisibility struct {
	inside bool
	OutsideSettings
}

// outsideView decides what to reveal after room access has been checked. Inside
// means a seat in the live session. A room role does not grant that seat.
func outsideView(nest Nest, viewerInside bool) outsideVisibility {
	return outsideVisibility{inside: viewerInside, OutsideSettings: nest.Outside}
}

func (v outsideVisibility) showsNames() bool { return v.inside || v.Names }

func (p ParticipantSummary) MarshalJSON() ([]byte, error) {
	if p.outside != nil {
		return json.Marshal(p.outside)
	}
	type fullParticipant ParticipantSummary
	return json.Marshal(fullParticipant(p))
}

func (s *Server) replyWithSession(c *fiber.Ctx, summary *SessionSummary) error {
	if summary == nil {
		return c.JSON(fiber.Map{"session": nil})
	}
	viewerID := currentUser(c).ID
	allowed, err := s.canSeeInsideNest(viewerID, summary.NestID)
	if err != nil {
		return err
	}
	if !allowed {
		return c.JSON(fiber.Map{"session": nil})
	}
	visible, err := s.sessionSeenBy(*summary, viewerID)
	if err != nil {
		return err
	}
	return c.JSON(fiber.Map{"session": visible})
}

func roundOutsideTime(raw string) string {
	when, err := time.Parse(time.RFC3339Nano, raw)
	if err != nil {
		return ""
	}
	return database.Timestamp(when.Truncate(time.Minute))
}

type outsideSignals struct {
	Speaking *bool `json:"speaking"`
	Muted    *bool `json:"muted"`
	Camera   *bool `json:"camera"`
	Screen   *bool `json:"screen"`
}

type outsideReport struct {
	outsideSignals
	spokenAt time.Time
}

func (v outsideVisibility) session(summary SessionSummary, reports map[string]outsideReport) SessionSummary {
	if v.inside {
		return summary
	}
	count := len(summary.Participants)
	visible := SessionSummary{NestID: summary.NestID, Status: summary.Status, Participants: []ParticipantSummary{}, ActiveParticipantCount: &count}
	sharing := false
	if v.Screen && !v.Names {
		visible.ScreenSharing = &sharing
	}
	if v.Names {
		visible.ID, visible.StartedAt = summary.ID, roundOutsideTime(summary.StartedAt)
	}
	for _, participant := range summary.Participants {
		report := reports[participant.UserID]
		if v.Screen && report.Screen != nil && *report.Screen {
			sharing = true
		}
		if !v.Names {
			continue
		}
		p := OutsideParticipant{UserID: participant.UserID, DisplayName: participant.DisplayName, JoinedAt: roundOutsideTime(participant.JoinedAt)}
		if v.Speaking {
			p.Speaking = report.Speaking
		}
		if v.Muted {
			p.Muted = report.Muted
		}
		if v.Camera {
			p.Camera = report.Camera
		}
		if v.Screen {
			p.Screen = report.Screen
		}
		visible.Participants = append(visible.Participants, ParticipantSummary{UserID: p.UserID, DisplayName: p.DisplayName, JoinedAt: p.JoinedAt, outside: &p})
	}
	// Do not expose the order of arrivals within one rounded minute.
	slices.SortFunc(visible.Participants, func(a, b ParticipantSummary) int {
		return cmp.Or(cmp.Compare(a.JoinedAt, b.JoinedAt), cmp.Compare(a.UserID, b.UserID))
	})
	return visible
}

// sessionSeenBy is the wire boundary for live session summaries.
func (s *Server) sessionSeenBy(summary SessionSummary, viewerID string) (SessionSummary, error) {
	s.outsideMu.Lock()
	defer s.outsideMu.Unlock()
	nest, err := s.findNest(summary.NestID)
	if err != nil {
		return SessionSummary{}, err
	}
	inside, err := s.hasOpenNestActivity(viewerID, nest.ID)
	if err != nil {
		return SessionSummary{}, err
	}
	return outsideView(nest, inside && sessionHasViewer(summary, viewerID)).session(summary, s.outsideReports[nest.ID]), nil
}

func sessionHasViewer(summary SessionSummary, viewerID string) bool {
	return slices.ContainsFunc(summary.Participants, func(p ParticipantSummary) bool { return p.UserID == viewerID })
}

// setNestOutside shares the occupancy lock used by session lifecycle writes.
func (s *Server) setNestOutside(nestID string, requested OutsideSettings) (Nest, error) {
	s.outsideMu.Lock()
	defer s.outsideMu.Unlock()
	nest, err := s.findNest(nestID)
	if err != nil {
		return Nest{}, err
	}
	if nest.Status != "active" {
		return Nest{}, fiber.NewError(fiber.StatusGone, "Nest is no longer active")
	}
	want := outsideSettings(requested.mask()).mask()
	current := nest.Outside.mask()
	effective := want
	var pending *int
	occupants, err := s.nestOccupantIDs(nestID, "")
	if err != nil {
		return Nest{}, err
	}
	if len(occupants) > 0 && want&^current != 0 {
		effective = want & current
		pending = &want
	}
	if effective == current && (pending == nil && nest.OutsidePending == nil ||
		pending != nil && nest.OutsidePending != nil && *pending == nest.OutsidePending.mask()) {
		return nest, nil
	}
	if _, err := s.db.Exec(`UPDATE nests SET outside_view = ?, outside_pending = ?, updated_at = ? WHERE id = ?`,
		effective, pending, database.Now(), nestID); err != nil {
		return Nest{}, err
	}
	flags := outsideSettings(effective)
	for id, report := range s.outsideReports[nestID] {
		if !flags.Speaking {
			report.Speaking = nil
			report.spokenAt = time.Time{}
		}
		if !flags.Muted {
			report.Muted = nil
		}
		if !flags.Camera {
			report.Camera = nil
		}
		if !flags.Screen {
			report.Screen = nil
		}
		if report.outsideSignals == (outsideSignals{}) {
			delete(s.outsideReports[nestID], id)
		} else {
			s.outsideReports[nestID][id] = report
		}
	}
	if len(s.outsideReports[nestID]) == 0 {
		delete(s.outsideReports, nestID)
	}
	s.broadcastNestUpdate(nestID, "nest.changed")
	s.broadcastInsideSessionUpdate(nestID, "", "nest.outside_changed")
	return s.findNest(nestID)
}

func applyOutsidePending(tx *database.Tx, nestID string) error {
	_, err := tx.Exec(`UPDATE nests SET outside_view = outside_pending, outside_pending = NULL
		WHERE id = ? AND outside_pending IS NOT NULL`, nestID)
	return err
}

func (s *Server) applyOutsideReport(nestID, userID string, patch outsideSignals, now time.Time) error {
	s.outsideMu.Lock()
	defer s.outsideMu.Unlock()
	nest, err := s.findNest(nestID)
	if err != nil {
		return err
	}
	var sessionID string
	if err := s.db.QueryRow(
		`SELECT ns.id FROM nest_sessions ns JOIN session_participants sp ON sp.session_id = ns.id
		 WHERE ns.nest_id = ? AND ns.ended_at IS NULL AND sp.user_id = ? AND sp.left_at IS NULL`,
		nestID, userID,
	).Scan(&sessionID); err != nil {
		return err
	}
	view := outsideView(nest, false)
	// Keep the database-owned ID as the map key. Fiber can reuse the buffer
	// behind a request parameter when it serves a later request.
	reports := s.outsideReports[nest.ID]
	anonymousScreen := !view.Names && view.Screen
	sharedBefore := anonymousScreen && screenIsShared(reports)
	report := reports[userID]
	changed := false
	update := func(next *bool, field **bool) bool {
		if next == nil || *field != nil && **field == *next {
			return false
		}
		value := *next
		*field = &value
		changed = true
		return true
	}
	if view.Speaking && now.Sub(report.spokenAt) >= time.Second && update(patch.Speaking, &report.Speaking) {
		report.spokenAt = now
	}
	if view.Muted {
		update(patch.Muted, &report.Muted)
	}
	if view.Camera {
		update(patch.Camera, &report.Camera)
	}
	if view.Screen {
		update(patch.Screen, &report.Screen)
	}
	if !changed {
		return nil
	}
	if s.outsideReports == nil {
		s.outsideReports = map[string]map[string]outsideReport{}
	}
	if reports == nil {
		reports = map[string]outsideReport{}
		s.outsideReports[nest.ID] = reports
	}
	reports[userID] = report
	if view.Names || anonymousScreen && sharedBefore != screenIsShared(reports) {
		s.publishSessionForViewers(nest, sessionID, "participant.state", sessionOutsideOnly)
	}
	return nil
}

func screenIsShared(reports map[string]outsideReport) bool {
	for _, report := range reports {
		if report.Screen != nil && *report.Screen {
			return true
		}
	}
	return false
}

// An answer can identify somebody inside when the knock was resolved. A later
// setting change should never reveal that identity to a person outside the call.
func (s *Server) knockSeenBy(knock Knock, viewerID string) (Knock, error) {
	if knock.NestID == nil || knock.ResolvedByUserID == nil || *knock.ResolvedByUserID == viewerID {
		return knock, nil
	}
	nest, err := s.findNest(*knock.NestID)
	if errors.Is(err, sql.ErrNoRows) {
		knock.ResolvedByUserID = nil
		return knock, nil
	}
	if err != nil {
		return Knock{}, err
	}
	var present bool
	err = s.db.QueryRow(`SELECT EXISTS (
		SELECT 1 FROM session_participants WHERE nest_id = ? AND user_id = ?
		AND left_at IS NULL AND joined_at <= ?
	)`, nest.ID, viewerID, knock.ResolvedAt).Scan(&present)
	if !outsideView(nest, present).inside {
		knock.ResolvedByUserID = nil
	}
	return knock, err
}

func (s *Server) presenceRoomSeenBy(activeNestID *string, viewerID string) (*string, error) {
	if activeNestID == nil {
		return nil, nil
	}
	nest, level, err := s.nestAccessByID(viewerID, *activeNestID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if nest.Status != "active" || level < nestAccessMember {
		return nil, nil
	}
	inside, err := s.hasOpenNestActivity(viewerID, nest.ID)
	if err != nil || !outsideView(nest, inside).showsNames() {
		return nil, err
	}
	return activeNestID, nil
}
