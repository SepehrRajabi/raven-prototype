package http

import (
	"database/sql"
	"errors"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"raven/services/api/internal/database"

	"github.com/gofiber/fiber/v2"
)

// A status is a line someone chooses to share: words and an emoji they type, and, when
// they turn it on in the app, what they are using. Only the current one is stored.
//
// Others see it when the person is online and not Invisible, and the viewer is their
// friend or shares a space with them where they turned it on. The line and the activity
// are turned on apart, and both start off in every space. Nobody else sees it, space
// owners and moderators included.

const (
	statusTextMaxRunes   = 80
	statusEmojiMaxRunes  = 16
	statusEmojiMaxBytes  = 64
	activityNameMaxRunes = 64
	// The furthest ahead a status may be set to clear.
	statusClearsMax = 366 * 24 * time.Hour
	// statusChangesPerMinute bounds how often one person sets their line, their activity or
	// a space's choice, counted apart. The app looks at what is open four times a minute.
	statusChangesPerMinute = 60
	// activityTTL is how long an activity is kept without being reported again. The app
	// repeats it every minute, so this allows for one report that is lost or late.
	activityTTL = 150 * time.Second
)

// statusActivityKinds are the verbs an activity is shown with.
var statusActivityKinds = map[string]bool{"playing": true, "listening": true, "watching": true, "using": true}

var (
	errStatusText     = fiber.NewError(fiber.StatusBadRequest, "A status can be up to 80 characters on one line.")
	errStatusEmoji    = fiber.NewError(fiber.StatusBadRequest, "A status’s emoji must be one emoji.")
	errStatusClears   = fiber.NewError(fiber.StatusBadRequest, "A status must clear at a time in the coming year.")
	errActivityKind   = fiber.NewError(fiber.StatusBadRequest, "An activity is playing, listening, watching or using.")
	errActivityName   = fiber.NewError(fiber.StatusBadRequest, "An activity needs a name of up to 64 characters.")
	errStatusNotShown = fiber.NewError(fiber.StatusNotFound, "You are not a member of this space.")
)

// PersonStatus is someone's status as another person may see it. Every field is left
// out when empty, and the whole status when there is nothing to show.
type PersonStatus struct {
	Text         string `json:"text,omitempty"`
	Emoji        string `json:"emoji,omitempty"`
	ActivityKind string `json:"activityKind,omitempty"`
	ActivityName string `json:"activityName,omitempty"`
}

func (p PersonStatus) empty() bool {
	return p.Text == "" && p.Emoji == "" && p.ActivityName == ""
}

// OwnStatus is the caller's own status, with when its line clears.
type OwnStatus struct {
	PersonStatus
	ClearsAt *string `json:"clearsAt,omitempty"`
}

// storedStatus is a status row with the line already dropped once it has cleared.
func storedStatus(text, emoji string, clearsAt sql.NullString, kind, name string, now time.Time) OwnStatus {
	status := OwnStatus{PersonStatus: PersonStatus{Text: text, Emoji: emoji, ActivityKind: kind, ActivityName: name}}
	if clearsAt.Valid && clearsAt.String != "" {
		at, err := time.Parse(time.RFC3339Nano, clearsAt.String)
		if err != nil || !at.After(now) {
			status.Text, status.Emoji = "", ""
		} else {
			value := clearsAt.String
			status.ClearsAt = &value
		}
	}
	if status.Text == "" && status.Emoji == "" {
		status.ClearsAt = nil
	}
	if status.ActivityName == "" {
		status.ActivityKind = ""
	}
	return status
}

func (s *Server) ownStatus(userID string) (OwnStatus, error) {
	var text, emoji, kind, name string
	var clearsAt sql.NullString
	err := s.db.QueryRow(
		`SELECT text, emoji, clears_at, activity_kind, activity_name FROM user_status WHERE user_id = ?`, userID,
	).Scan(&text, &emoji, &clearsAt, &kind, &name)
	if errors.Is(err, sql.ErrNoRows) {
		return OwnStatus{}, nil
	}
	if err != nil {
		return OwnStatus{}, err
	}
	return storedStatus(text, emoji, clearsAt, kind, name, time.Now().UTC()), nil
}

const statusOfFriendsSQL = `st.user_id IN (SELECT friend_user_id FROM friendships WHERE user_id = ?)`

// statusInSpacesSQL matches the people who turned column on in an active space the viewer
// is also a member of.
func statusInSpacesSQL(column string) string {
	return `st.user_id IN (
		SELECT theirs.user_id FROM tree_members theirs
		JOIN tree_members mine ON mine.tree_id = theirs.tree_id
		JOIN trees t ON t.id = theirs.tree_id
		WHERE mine.user_id = ? AND mine.state = 'joined'
		  AND theirs.state = 'joined' AND theirs.` + column + ` = TRUE
		  AND t.status = 'active')`
}

// statusesSeenBy returns the statuses viewerID may see, by person: friends see the line
// and the activity, members of a space only what was turned on for it. It does not know
// about presence: callers drop the status of anyone offline or Invisible
// (statusWhenPresent).
func (s *Server) statusesSeenBy(viewerID string) (map[string]PersonStatus, error) {
	return s.statusesWhere(viewerID,
		statusOfFriendsSQL+" OR "+statusInSpacesSQL("share_status"),
		statusOfFriendsSQL+" OR "+statusInSpacesSQL("share_activity"),
		viewerID, viewerID)
}

// friendStatusesSeenBy is statusesSeenBy for friends alone. Every client asks for its
// friends four times a minute, so it does not go through everyone in their spaces.
func (s *Server) friendStatusesSeenBy(viewerID string) (map[string]PersonStatus, error) {
	return s.statusesWhere(viewerID, statusOfFriendsSQL, statusOfFriendsSQL, viewerID)
}

// statusesWhere returns the statuses of the people lineSeen or activitySeen match, each
// with only the part it matched. args fill the placeholders of each condition in turn.
func (s *Server) statusesWhere(viewerID, lineSeen, activitySeen string, args ...any) (map[string]PersonStatus, error) {
	params := append(append(append([]any{}, args...), args...), viewerID)
	rows, err := s.db.Query(
		`SELECT user_id, text, emoji, clears_at, activity_kind, activity_name, line_seen, activity_seen FROM (
		   SELECT st.user_id, st.text, st.emoji, st.clears_at, st.activity_kind, st.activity_name,
		     CASE WHEN `+lineSeen+` THEN 1 ELSE 0 END AS line_seen,
		     CASE WHEN `+activitySeen+` THEN 1 ELSE 0 END AS activity_seen
		   FROM user_status st
		   WHERE st.user_id <> ?
		     AND (st.text <> '' OR st.emoji <> '' OR st.activity_name <> '')
		 ) seen
		 WHERE (line_seen = 1 AND (text <> '' OR emoji <> '')) OR (activity_seen = 1 AND activity_name <> '')`,
		params...,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	now := time.Now().UTC()
	statuses := map[string]PersonStatus{}
	for rows.Next() {
		var userID, text, emoji, kind, name string
		var clearsAt sql.NullString
		var lineShown, activityShown int
		if err := rows.Scan(&userID, &text, &emoji, &clearsAt, &kind, &name, &lineShown, &activityShown); err != nil {
			return nil, err
		}
		status := storedStatus(text, emoji, clearsAt, kind, name, now).PersonStatus
		if lineShown == 0 {
			status.Text, status.Emoji = "", ""
		}
		if activityShown == 0 {
			status.ActivityKind, status.ActivityName = "", ""
		}
		if !status.empty() {
			statuses[userID] = status
		}
	}
	return statuses, rows.Err()
}

// statusWhenPresent is the status to show beside someone whose effective presence is
// state: none while they are offline or Invisible, so a status never gives them away.
func statusWhenPresent(statuses map[string]PersonStatus, userID, state string) *PersonStatus {
	if state == "offline" || state == "invisible" {
		return nil
	}
	status, ok := statuses[userID]
	if !ok {
		return nil
	}
	return &status
}

// cleanStatusText tidies a line or an activity's name. Marks that override or embed a text
// direction are dropped: a status stands beside names and roles and must not rearrange
// them. The joiners and plain direction marks that Persian and Arabic use stay, but a line
// of nothing else is empty.
func cleanStatusText(value string) (string, error) {
	value = strings.TrimSpace(strings.Map(func(r rune) rune {
		if (r >= 0x202a && r <= 0x202e) || (r >= 0x2066 && r <= 0x2069) {
			return -1
		}
		return r
	}, strings.ToValidUTF8(value, "\x00")))
	if strings.IndexFunc(value, func(r rune) bool { return !unicode.IsSpace(r) && !unicode.Is(unicode.Cf, r) }) < 0 {
		return "", nil
	}
	if !utf8.ValidString(value) || utf8.RuneCountInString(value) > statusTextMaxRunes {
		return "", errStatusText
	}
	for _, r := range value {
		if r == '\n' || r == '\r' || r == ' ' || r == ' ' || (unicode.IsControl(r) && r != '\t') {
			return "", errStatusText
		}
	}
	return strings.ReplaceAll(value, "\t", " "), nil
}

// cleanStatusEmoji accepts exactly one emoji, however many code points it is made of, so
// the field cannot carry a second line of text.
func cleanStatusEmoji(value string) (string, error) {
	value = strings.TrimSpace(value)
	if value == "" {
		return "", nil
	}
	if !utf8.ValidString(value) || len(value) > statusEmojiMaxBytes || utf8.RuneCountInString(value) > statusEmojiMaxRunes || !isOneEmoji([]rune(value)) {
		return "", errStatusEmoji
	}
	return value, nil
}

const (
	emojiJoiner   = 0x200d
	emojiVariant  = 0xfe0f
	emojiKeycap   = 0x20e3
	emojiTagFirst = 0xe0020
	emojiTagLast  = 0xe007f
)

// isOneEmoji reports whether runes are a single emoji: a keycap (1️⃣), a flag made of two
// regional letters (🇮🇷), or symbols joined into one picture (👩🏽‍💻), each with its skin tone,
// variation selector or tags (🏴󠁧󠁢󠁳󠁣󠁴󠁿).
func isOneEmoji(runes []rune) bool {
	if first := runes[0]; (first >= '0' && first <= '9') || first == '#' || first == '*' {
		rest := runes[1:]
		if len(rest) > 0 && rest[0] == emojiVariant {
			rest = rest[1:]
		}
		return len(rest) == 1 && rest[0] == emojiKeycap
	}
	if isRegionalLetter(runes[0]) {
		return len(runes) == 2 && isRegionalLetter(runes[1])
	}
	for at := 0; ; at++ {
		if at >= len(runes) || !isEmojiBase(runes[at]) {
			return false
		}
		at++
		for at < len(runes) && isEmojiModifier(runes[at]) {
			at++
		}
		if at == len(runes) {
			return true
		}
		if runes[at] != emojiJoiner {
			return false
		}
	}
}

func isRegionalLetter(r rune) bool { return r >= 0x1f1e6 && r <= 0x1f1ff }

func isEmojiModifier(r rune) bool {
	return r == emojiVariant || (r >= 0x1f3fb && r <= 0x1f3ff) || (r >= emojiTagFirst && r <= emojiTagLast)
}

func isEmojiBase(r rune) bool {
	switch r {
	case '©', '®', '‼', '⁉', 'ℹ', '〰', '〽':
		// Emoji that Unicode files under letters and punctuation, or outside the ranges below.
		return true
	}
	if r >= 0x1f000 && r <= 0x1faff {
		return !isRegionalLetter(r)
	}
	return r >= 0x2100 && r <= 0x3299 && unicode.In(r, unicode.So, unicode.Sm)
}

func cleanStatusClears(value *string, now time.Time) (*string, error) {
	if value == nil || strings.TrimSpace(*value) == "" {
		return nil, nil
	}
	at, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(*value))
	if err != nil || !at.After(now) || at.Sub(now) > statusClearsMax {
		return nil, errStatusClears
	}
	stamp := database.Timestamp(at)
	return &stamp, nil
}

// registerStatusRoutes limits what sets something, since each change makes every client
// look again. Clearing is never refused, so nobody is kept from taking a status down; it
// announces nothing unless there was something to clear.
func (s *Server) registerStatusRoutes(service fiber.Router) {
	limit := func(route string) fiber.Handler {
		return s.userLimiter(route, statusChangesPerMinute, time.Minute, "You’re changing your status too quickly. Try again in a moment.")
	}
	service.Post("/status", limit("status"), s.setStatus)
	service.Delete("/status", s.clearStatus)
	service.Post("/status/activity", limit("status activity"), s.setActivity)
	service.Delete("/status/activity", s.clearActivity)
	service.Post("/trees/:id/share-status", limit("share status"), s.setTreeShareStatus)
}

// statusChanged tells connected clients to look again. It never says whose status it was.
func (s *Server) statusChanged() {
	s.events.publish(LiveUpdate{Type: "presence.changed", At: database.Now()})
}

// setStatus sets the caller's line. An empty line and emoji clear it; the activity is
// left as it is.
func (s *Server) setStatus(c *fiber.Ctx) error {
	user := currentUser(c)
	var body struct {
		Text     string  `json:"text"`
		Emoji    string  `json:"emoji"`
		ClearsAt *string `json:"clearsAt"`
	}
	if err := c.BodyParser(&body); err != nil {
		return fiber.NewError(fiber.StatusBadRequest, "invalid status payload")
	}
	text, err := cleanStatusText(body.Text)
	if err != nil {
		return err
	}
	emoji, err := cleanStatusEmoji(body.Emoji)
	if err != nil {
		return err
	}
	clearsAt, err := cleanStatusClears(body.ClearsAt, time.Now().UTC())
	if err != nil {
		return err
	}
	if text == "" && emoji == "" {
		return s.clearStatus(c)
	}
	changed, err := rowsChanged(s.db.Exec(
		`INSERT INTO user_status (user_id, text, emoji, clears_at, updated_at) VALUES (?, ?, ?, ?, ?)
		 ON CONFLICT(user_id) DO UPDATE SET text = excluded.text, emoji = excluded.emoji, clears_at = excluded.clears_at, updated_at = excluded.updated_at
		 WHERE user_status.text <> excluded.text OR user_status.emoji <> excluded.emoji OR COALESCE(user_status.clears_at, '') <> COALESCE(excluded.clears_at, '')`,
		user.ID, text, emoji, nullableStringPtr(clearsAt), database.Now(),
	))
	if err != nil {
		return err
	}
	return s.respondStatus(c, user.ID, changed)
}

func (s *Server) clearStatus(c *fiber.Ctx) error {
	user := currentUser(c)
	changed, err := rowsChanged(s.db.Exec(
		`UPDATE user_status SET text = '', emoji = '', clears_at = NULL, updated_at = ? WHERE user_id = ? AND (text <> '' OR emoji <> '')`,
		database.Now(), user.ID,
	))
	if err != nil {
		return err
	}
	return s.respondStatus(c, user.ID, changed)
}

// setActivity is sent by the app when what it shows of the caller changes, and again every
// minute while it stays (repeat). The app decides what counts (only the apps the person
// added) and sends nothing else. With several devices the latest change is shown: a repeat
// fills in when nothing is, and never replaces what another device shows.
func (s *Server) setActivity(c *fiber.Ctx) error {
	user, sessionID := currentUser(c), authSessionID(c)
	var body struct {
		Kind   string `json:"kind"`
		Name   string `json:"name"`
		Repeat bool   `json:"repeat"`
	}
	if err := c.BodyParser(&body); err != nil {
		return fiber.NewError(fiber.StatusBadRequest, "invalid activity payload")
	}
	kind := strings.ToLower(strings.TrimSpace(body.Kind))
	if !statusActivityKinds[kind] {
		return errActivityKind
	}
	name, err := cleanStatusText(body.Name)
	if err != nil || name == "" || utf8.RuneCountInString(name) > activityNameMaxRunes {
		return errActivityName
	}
	now := database.Now()
	// Nothing anyone sees changes when this device shows the same already.
	same, err := rowsChanged(s.db.Exec(
		`UPDATE user_status SET activity_at = ? WHERE user_id = ? AND activity_session_id = ? AND activity_kind = ? AND activity_name = ?`,
		now, user.ID, sessionID, kind, name,
	))
	if err != nil {
		return err
	}
	if same {
		return s.respondStatus(c, user.ID, false)
	}
	changed, err := rowsChanged(s.db.Exec(
		`INSERT INTO user_status (user_id, activity_kind, activity_name, activity_session_id, activity_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
		 ON CONFLICT(user_id) DO UPDATE SET activity_kind = excluded.activity_kind, activity_name = excluded.activity_name,
		   activity_session_id = excluded.activity_session_id, activity_at = excluded.activity_at, updated_at = excluded.updated_at
		 WHERE user_status.activity_name = '' OR user_status.activity_session_id = excluded.activity_session_id OR ? = FALSE`,
		user.ID, kind, name, sessionID, now, now, body.Repeat,
	))
	if err != nil {
		return err
	}
	return s.respondStatus(c, user.ID, changed)
}

// clearActivity takes down what the calling device shows. What another device of theirs
// shows stays: that device still has sharing on.
func (s *Server) clearActivity(c *fiber.Ctx) error {
	user := currentUser(c)
	changed, err := s.clearActivityOf(authSessionID(c))
	if err != nil {
		return err
	}
	return s.respondStatus(c, user.ID, changed)
}

// clearActivityOf drops the activity a sign-in reported, and says whether there was one.
func (s *Server) clearActivityOf(sessionID string) (bool, error) {
	return rowsChanged(s.db.Exec(
		`UPDATE user_status SET activity_kind = '', activity_name = '', activity_session_id = '', activity_at = '', updated_at = ?
		 WHERE activity_session_id = ? AND activity_name <> ''`,
		database.Now(), sessionID,
	))
}

// endActivityOf is clearActivityOf for a device that is leaving or was signed out.
func (s *Server) endActivityOf(sessionID string) error {
	changed, err := s.clearActivityOf(sessionID)
	if changed {
		s.statusChanged()
	}
	return err
}

func rowsChanged(result sql.Result, err error) (bool, error) {
	if err != nil {
		return false, err
	}
	changed, err := result.RowsAffected()
	return changed > 0, err
}

// clearLapsedActivities drops every activity its device stopped reporting without saying
// so (the app crashed, the computer slept), and reports whether there were any. Being
// online is not enough to keep one: that may be another device of theirs.
func (s *Server) clearLapsedActivities(now time.Time) (bool, error) {
	return rowsChanged(s.db.Exec(
		`UPDATE user_status SET activity_kind = '', activity_name = '', activity_session_id = '', activity_at = '', updated_at = ?
		 WHERE activity_name <> '' AND activity_at < ?`,
		database.Timestamp(now), database.Timestamp(now.Add(-activityTTL)),
	))
}

// clearExpiredStatuses empties the lines whose time has come, so they are not kept, and
// reports whether there were any: connected clients are told, since nothing else would.
func (s *Server) clearExpiredStatuses(now time.Time) (bool, error) {
	return rowsChanged(s.db.Exec(
		`UPDATE user_status SET text = '', emoji = '', clears_at = NULL, updated_at = ? WHERE clears_at IS NOT NULL AND clears_at <= ?`,
		database.Timestamp(now), database.Timestamp(now),
	))
}

func (s *Server) respondStatus(c *fiber.Ctx, userID string, changed bool) error {
	status, err := s.ownStatus(userID)
	if err != nil {
		return err
	}
	if changed {
		s.statusChanged()
	}
	return c.JSON(fiber.Map{"status": status})
}

// setTreeShareStatus lets the caller choose what the members of one space see: their
// line (shareStatus), what they are using (shareActivity), or both. A choice left out
// stays as it is. Friends see both either way.
func (s *Server) setTreeShareStatus(c *fiber.Ctx) error {
	user := currentUser(c)
	treeID := strings.TrimSpace(c.Params("id"))
	var body struct {
		ShareStatus   *bool `json:"shareStatus"`
		ShareActivity *bool `json:"shareActivity"`
	}
	if err := c.BodyParser(&body); err != nil || (body.ShareStatus == nil && body.ShareActivity == nil) {
		return fiber.NewError(fiber.StatusBadRequest, "invalid share payload")
	}
	line, activity, member, err := s.statusSharing(treeID, user.ID)
	if err != nil {
		return err
	}
	if !member {
		return errStatusNotShown
	}
	if body.ShareStatus != nil {
		line = *body.ShareStatus
	}
	if body.ShareActivity != nil {
		activity = *body.ShareActivity
	}
	changed, err := rowsChanged(s.db.Exec(
		`UPDATE tree_members SET share_status = ?, share_activity = ?, updated_at = ?
		 WHERE tree_id = ? AND user_id = ? AND state = 'joined' AND (share_status <> ? OR share_activity <> ?)`,
		line, activity, database.Now(), treeID, user.ID, line, activity,
	))
	if err != nil {
		return err
	}
	if changed {
		s.statusChanged()
	}
	return c.JSON(fiber.Map{"shareStatus": line, "shareActivity": activity})
}

// sharesStatusIn says whether userID shows their line and their activity in a space,
// false for both when they are not a member.
func (s *Server) sharesStatusIn(treeID, userID string) (line, activity bool, err error) {
	line, activity, _, err = s.statusSharing(treeID, userID)
	return line, activity, err
}

func (s *Server) statusSharing(treeID, userID string) (line, activity, member bool, err error) {
	err = s.db.QueryRow(
		`SELECT share_status, share_activity FROM tree_members WHERE tree_id = ? AND user_id = ? AND state = 'joined'`, treeID, userID,
	).Scan(&line, &activity)
	if errors.Is(err, sql.ErrNoRows) {
		return false, false, false, nil
	}
	return line, activity, err == nil, err
}
