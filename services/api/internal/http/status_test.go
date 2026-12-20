package http

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"raven/services/api/internal/database"
)

type statusPayload struct {
	Status OwnStatus `json:"status"`
}

func statusOnline(t *testing.T, server *Server, people ...chatPerson) {
	t.Helper()
	for _, person := range people {
		chatDo(t, server, http.MethodPost, person.token, "/v1/presence/heartbeat", map[string]bool{"nestHeartbeat": false}, http.StatusOK)
	}
}

func statusHome(t *testing.T, server *Server, person chatPerson) HomeState {
	t.Helper()
	return chatDecode[HomeState](t, chatDo(t, server, http.MethodGet, person.token, "/v1/home", nil, http.StatusOK))
}

// statusOfFriend is what viewer sees of friendID in their friends list.
func statusOfFriend(t *testing.T, server *Server, viewer chatPerson, friendID string) *PersonStatus {
	t.Helper()
	for _, friend := range statusHome(t, server, viewer).Friends {
		if friend.UserID == friendID {
			return friend.Status
		}
	}
	t.Fatalf("%s is not in the friends list", friendID)
	return nil
}

func statusTree(t *testing.T, server *Server, viewer chatPerson, treeID string) TreeDetails {
	t.Helper()
	return chatDecode[TreeDetails](t, chatDo(t, server, http.MethodGet, viewer.token, "/v1/trees/"+treeID, nil, http.StatusOK))
}

// statusOfMember is what viewer sees of memberID in a space's member list.
func statusOfMember(t *testing.T, server *Server, viewer chatPerson, treeID, memberID string) *PersonStatus {
	t.Helper()
	for _, member := range statusTree(t, server, viewer, treeID).Members {
		if member.UserID == memberID {
			return member.Status
		}
	}
	t.Fatalf("%s is not a member of %s", memberID, treeID)
	return nil
}

// statusShare sets whether a space sees person's line.
func statusShare(t *testing.T, server *Server, person chatPerson, treeID string, share bool) {
	t.Helper()
	statusShareChoice(t, server, person, treeID, map[string]bool{"shareStatus": share})
}

func statusShareChoice(t *testing.T, server *Server, person chatPerson, treeID string, choice map[string]bool) TreeViewer {
	t.Helper()
	return chatDecode[TreeViewer](t, chatDo(t, server, http.MethodPost, person.token, "/v1/trees/"+treeID+"/share-status", choice, http.StatusOK))
}

func TestStatusReachesFriendsAndTheSpacesChosen(t *testing.T) {
	server, aliceToken := newTestServer(t)
	alice := chatAlice(t, server, aliceToken)
	bob := chatNewPerson(t, server, "bob")
	carol := chatNewPerson(t, server, "carol")
	dave := chatNewPerson(t, server, "dave")
	chatBefriend(t, server, alice, bob)
	shared := chatNewTree(t, server, alice, "Studio", carol)
	other := chatNewTree(t, server, dave, "Elsewhere", alice)
	statusOnline(t, server, alice, bob, carol, dave)

	set := chatDecode[statusPayload](t, chatDo(t, server, http.MethodPost, alice.token, "/v1/status", map[string]string{"text": "  Mixing tonight ", "emoji": "🎧"}, http.StatusOK))
	if set.Status.Text != "Mixing tonight" || set.Status.Emoji != "🎧" || set.Status.ClearsAt != nil {
		t.Fatalf("unexpected status: %+v", set.Status)
	}
	if own := statusHome(t, server, alice).Status; own.Text != "Mixing tonight" {
		t.Fatalf("home should carry your own status: %+v", own)
	}

	if got := statusOfFriend(t, server, bob, alice.user.ID); got == nil || got.Text != "Mixing tonight" {
		t.Fatalf("a friend should see the status: %+v", got)
	}
	// Spaces are off until chosen.
	if got := statusOfMember(t, server, carol, shared.id, alice.user.ID); got != nil {
		t.Fatalf("a space nobody chose should not see the status: %+v", got)
	}
	if statusTree(t, server, alice, shared.id).Viewer.ShareStatus {
		t.Fatal("sharing should start off")
	}
	statusShare(t, server, alice, shared.id, true)
	if !statusTree(t, server, alice, shared.id).Viewer.ShareStatus {
		t.Fatal("the space should now say it is shared with")
	}
	if got := statusOfMember(t, server, carol, shared.id, alice.user.ID); got == nil || got.Emoji != "🎧" {
		t.Fatalf("the chosen space should see the status: %+v", got)
	}
	if got := statusOfMember(t, server, dave, other.id, alice.user.ID); got != nil {
		t.Fatalf("another space should not: %+v", got)
	}

	// Invisible hides it from everyone, and so does being offline.
	chatDo(t, server, http.MethodPost, alice.token, "/v1/presence", map[string]string{"state": "invisible", "reachability": "unavailable"}, http.StatusOK)
	if got := statusOfFriend(t, server, bob, alice.user.ID); got != nil {
		t.Fatalf("Invisible should hide the status: %+v", got)
	}
	if got := statusOfMember(t, server, carol, shared.id, alice.user.ID); got != nil {
		t.Fatalf("Invisible should hide the status in spaces: %+v", got)
	}
	chatDo(t, server, http.MethodPost, alice.token, "/v1/presence", map[string]string{"state": "available"}, http.StatusOK)
	chatDo(t, server, http.MethodPost, alice.token, "/v1/presence/goodbye", nil, http.StatusNoContent)
	if got := statusOfFriend(t, server, bob, alice.user.ID); got != nil {
		t.Fatalf("offline should hide the status: %+v", got)
	}
	statusOnline(t, server, alice)
	if got := statusOfFriend(t, server, bob, alice.user.ID); got == nil {
		t.Fatal("the typed line should come back with them")
	}

	// Turning the space off again.
	statusShare(t, server, alice, shared.id, false)
	if got := statusOfMember(t, server, carol, shared.id, alice.user.ID); got != nil {
		t.Fatalf("the space was turned off: %+v", got)
	}

	// Clearing.
	cleared := chatDecode[statusPayload](t, chatDo(t, server, http.MethodDelete, alice.token, "/v1/status", nil, http.StatusOK))
	if cleared.Status.Text != "" || cleared.Status.Emoji != "" {
		t.Fatalf("status should be clear: %+v", cleared.Status)
	}
	if got := statusOfFriend(t, server, bob, alice.user.ID); got != nil {
		t.Fatalf("a cleared status should not show: %+v", got)
	}
}

func TestASpaceSeesOnlyWhatWasTurnedOnForIt(t *testing.T) {
	server, aliceToken := newTestServer(t)
	alice := chatAlice(t, server, aliceToken)
	bob := chatNewPerson(t, server, "bob")
	carol := chatNewPerson(t, server, "carol")
	chatBefriend(t, server, alice, bob)
	tree := chatNewTree(t, server, alice, "Studio", bob, carol)
	statusOnline(t, server, alice, bob, carol)
	chatDo(t, server, http.MethodPost, alice.token, "/v1/status", map[string]string{"text": "Mixing tonight", "emoji": "🎧"}, http.StatusOK)
	chatDo(t, server, http.MethodPost, alice.token, "/v1/status/activity", map[string]string{"kind": "using", "name": "Blender"}, http.StatusOK)
	both := PersonStatus{Text: "Mixing tonight", Emoji: "🎧", ActivityKind: "using", ActivityName: "Blender"}
	line := PersonStatus{Text: "Mixing tonight", Emoji: "🎧"}
	activity := PersonStatus{ActivityKind: "using", ActivityName: "Blender"}
	seen := func(got *PersonStatus) PersonStatus {
		if got == nil {
			return PersonStatus{}
		}
		return *got
	}

	for _, step := range []struct {
		what   string
		choice map[string]bool
		viewer TreeViewer
		carol  PersonStatus
	}{
		{"the line alone", map[string]bool{"shareStatus": true}, TreeViewer{ShareStatus: true}, line},
		{"both", map[string]bool{"shareActivity": true}, TreeViewer{ShareStatus: true, ShareActivity: true}, both},
		{"the activity alone", map[string]bool{"shareStatus": false}, TreeViewer{ShareActivity: true}, activity},
		{"neither", map[string]bool{"shareStatus": false, "shareActivity": false}, TreeViewer{}, PersonStatus{}},
	} {
		answer := statusShareChoice(t, server, alice, tree.id, step.choice)
		if answer.ShareStatus != step.viewer.ShareStatus || answer.ShareActivity != step.viewer.ShareActivity {
			t.Errorf("%s: answered %+v", step.what, answer)
		}
		if viewer := statusTree(t, server, alice, tree.id).Viewer; viewer.ShareStatus != step.viewer.ShareStatus || viewer.ShareActivity != step.viewer.ShareActivity {
			t.Errorf("%s: the space says %+v", step.what, viewer)
		}
		if got := seen(statusOfMember(t, server, carol, tree.id, alice.user.ID)); got != step.carol {
			t.Errorf("%s: a member sees %+v, want %+v", step.what, got, step.carol)
		}
		// A friend sees both, in the space as in their friends list.
		if got := seen(statusOfMember(t, server, bob, tree.id, alice.user.ID)); got != both {
			t.Errorf("%s: a friend in the space sees %+v", step.what, got)
		}
		if got := seen(statusOfFriend(t, server, bob, alice.user.ID)); got != both {
			t.Errorf("%s: a friend sees %+v", step.what, got)
		}
	}

	// With only the activity on, a member sees nothing while there is no activity.
	statusShareChoice(t, server, alice, tree.id, map[string]bool{"shareActivity": true})
	chatDo(t, server, http.MethodDelete, alice.token, "/v1/status/activity", nil, http.StatusOK)
	if got := statusOfMember(t, server, carol, tree.id, alice.user.ID); got != nil {
		t.Fatalf("only the line is left, and the space does not see it: %+v", got)
	}
}

func TestStatusClearsAtTheChosenTime(t *testing.T) {
	server, alice, bob, _ := chatPair(t)
	statusOnline(t, server, alice, bob)
	clears := time.Now().Add(time.Hour).UTC().Format(time.RFC3339)
	set := chatDecode[statusPayload](t, chatDo(t, server, http.MethodPost, alice.token, "/v1/status", map[string]string{"text": "Back at six", "clearsAt": clears}, http.StatusOK))
	if set.Status.ClearsAt == nil {
		t.Fatalf("the clearing time should be kept: %+v", set.Status)
	}
	if got := statusOfFriend(t, server, bob, alice.user.ID); got == nil || got.Text != "Back at six" {
		t.Fatalf("friend should see it before it clears: %+v", got)
	}
	// The time passes.
	if _, err := server.db.Exec(`UPDATE user_status SET clears_at = ? WHERE user_id = ?`, database.Timestamp(time.Now().Add(-time.Minute)), alice.user.ID); err != nil {
		t.Fatal(err)
	}
	if got := statusOfFriend(t, server, bob, alice.user.ID); got != nil {
		t.Fatalf("a status past its time should not show: %+v", got)
	}
	if own := statusHome(t, server, alice).Status; own.Text != "" || own.ClearsAt != nil {
		t.Fatalf("nor to its owner: %+v", own)
	}
	// Maintenance then forgets it, and says so once.
	if cleared, err := server.clearExpiredStatuses(time.Now().UTC()); err != nil || !cleared {
		t.Fatalf("expired line should be cleared: %v %v", cleared, err)
	}
	if cleared, err := server.clearExpiredStatuses(time.Now().UTC()); err != nil || cleared {
		t.Fatalf("nothing is left to clear: %v %v", cleared, err)
	}
	var text string
	if err := server.db.QueryRow(`SELECT text FROM user_status WHERE user_id = ?`, alice.user.ID).Scan(&text); err != nil || text != "" {
		t.Fatalf("the line should be gone from the database: %q %v", text, err)
	}
}

func TestStatusRefusesWhatIsNotAStatus(t *testing.T) {
	server, aliceToken := newTestServer(t)
	alice := chatAlice(t, server, aliceToken)
	bad := []map[string]any{
		{"text": strings.Repeat("a", 81)},
		{"text": "two\nlines"},
		{"text": "ok", "emoji": "hi"},
		{"text": "ok", "emoji": "🎧 more"},
		{"text": "ok", "clearsAt": time.Now().Add(-time.Hour).UTC().Format(time.RFC3339)},
		{"text": "ok", "clearsAt": time.Now().Add(400 * 24 * time.Hour).UTC().Format(time.RFC3339)},
		{"text": "ok", "clearsAt": "tomorrow"},
	}
	for _, body := range bad {
		chatDo(t, server, http.MethodPost, alice.token, "/v1/status", body, http.StatusBadRequest)
	}
	chatDo(t, server, http.MethodPost, alice.token, "/v1/status", map[string]string{"emoji": "👩🏽‍💻"}, http.StatusOK)
	chatDo(t, server, http.MethodPost, alice.token, "/v1/status", map[string]string{"text": strings.Repeat("ب", 80)}, http.StatusOK)

	for _, body := range []map[string]string{
		{"kind": "doing", "name": "Blender"},
		{"kind": "using", "name": ""},
		{"kind": "using", "name": strings.Repeat("a", 65)},
	} {
		chatDo(t, server, http.MethodPost, alice.token, "/v1/status/activity", body, http.StatusBadRequest)
	}
	chatDo(t, server, http.MethodPost, alice.token, "/v1/trees/nowhere/share-status", map[string]bool{"shareStatus": true}, http.StatusNotFound)
	chatDo(t, server, http.MethodPost, alice.token, "/v1/trees/nowhere/share-status", map[string]bool{"shareActivity": true}, http.StatusNotFound)
	chatDo(t, server, http.MethodPost, alice.token, "/v1/trees/nowhere/share-status", map[string]string{}, http.StatusBadRequest)
	chatDo(t, server, http.MethodPost, alice.token, "/v1/trees/nowhere/share-status", map[string]bool{"share": true}, http.StatusBadRequest)
}

func TestActivityEndsWithTheSession(t *testing.T) {
	server, alice, bob, _ := chatPair(t)
	statusOnline(t, server, alice, bob)
	chatDo(t, server, http.MethodPost, alice.token, "/v1/status", map[string]string{"text": "Around"}, http.StatusOK)
	set := chatDecode[statusPayload](t, chatDo(t, server, http.MethodPost, alice.token, "/v1/status/activity", map[string]string{"kind": "Playing", "name": "Chess"}, http.StatusOK))
	if set.Status.ActivityKind != "playing" || set.Status.ActivityName != "Chess" || set.Status.Text != "Around" {
		t.Fatalf("unexpected status: %+v", set.Status)
	}
	if got := statusOfFriend(t, server, bob, alice.user.ID); got == nil || got.ActivityName != "Chess" || got.ActivityKind != "playing" {
		t.Fatalf("friend should see the activity: %+v", got)
	}

	// Turning it off in the app.
	if cleared := chatDecode[statusPayload](t, chatDo(t, server, http.MethodDelete, alice.token, "/v1/status/activity", nil, http.StatusOK)); cleared.Status.ActivityName != "" || cleared.Status.Text != "Around" {
		t.Fatalf("only the activity should go: %+v", cleared.Status)
	}

	// Closing the app.
	chatDo(t, server, http.MethodPost, alice.token, "/v1/status/activity", map[string]string{"kind": "using", "name": "Blender"}, http.StatusOK)
	chatDo(t, server, http.MethodPost, alice.token, "/v1/presence/goodbye", nil, http.StatusNoContent)
	if own := statusHome(t, server, alice).Status; own.ActivityName != "" || own.Text != "Around" {
		t.Fatalf("goodbye should end the activity and keep the line: %+v", own)
	}
}

// statusDevice signs person in on one more device.
func statusDevice(t *testing.T, server *Server, person chatPerson) chatPerson {
	t.Helper()
	return chatPerson{user: person.user, token: loginTestUser(t, server, person.user.Username)}
}

func statusShow(t *testing.T, server *Server, device chatPerson, name string, repeat bool) {
	t.Helper()
	chatDo(t, server, http.MethodPost, device.token, "/v1/status/activity", map[string]any{"kind": "playing", "name": name, "repeat": repeat}, http.StatusOK)
}

func TestAnActivityLapsesWhenItsDeviceGoesQuietWhateverElseIsOnline(t *testing.T) {
	server, desktop, bob, _ := chatPair(t)
	laptop := statusDevice(t, server, desktop)
	statusOnline(t, server, desktop, laptop, bob)
	statusShow(t, server, desktop, "Chess", false)
	// The time of the last report, moved back instead of waiting.
	reported := func(ago time.Duration) {
		t.Helper()
		if _, err := server.db.Exec(`UPDATE user_status SET activity_at = ? WHERE user_id = ?`, database.Timestamp(time.Now().Add(-ago)), desktop.user.ID); err != nil {
			t.Fatal(err)
		}
	}
	seen := func() string {
		t.Helper()
		if got := statusOfFriend(t, server, bob, desktop.user.ID); got != nil {
			return got.ActivityName
		}
		return ""
	}
	stream := server.events.subscribe("observer")

	reported(activityTTL - 20*time.Second)
	server.runMaintenance(time.Now().UTC())
	if seen() != "Chess" || statusUpdates(t, stream) != 0 {
		t.Fatal("one late report should not end it")
	}
	// Repeating it keeps it, and tells nobody anything.
	statusShow(t, server, desktop, "Chess", true)
	server.runMaintenance(time.Now().Add(activityTTL - 20*time.Second).UTC())
	if seen() != "Chess" {
		t.Fatal("a repeat should keep it")
	}
	statusUpdates(t, stream)

	// The desktop sleeps. The laptop keeps the person online, and shows nothing.
	reported(activityTTL + time.Second)
	statusOnline(t, server, laptop)
	server.runMaintenance(time.Now().UTC())
	if got := seen(); got != "" {
		t.Fatalf("the desktop went quiet, but friends still see %q", got)
	}
	if statusUpdates(t, stream, desktop.user.ID, "Chess") == 0 {
		t.Fatal("friends should be told to look again")
	}
	// It wakes, and its next repeat brings the activity back.
	statusShow(t, server, desktop, "Chess", true)
	if got := seen(); got != "Chess" {
		t.Fatalf("the repeat should bring it back, got %q", got)
	}
}

func TestOneDeviceDoesNotEndWhatAnotherShows(t *testing.T) {
	server, desktop, _, _ := chatPair(t)
	laptop := statusDevice(t, server, desktop)
	statusOnline(t, server, desktop, laptop)
	showing := func(want, why string) {
		t.Helper()
		if got := statusHome(t, server, desktop).Status.ActivityName; got != want {
			t.Fatalf("%s: showing %q, want %q", why, got, want)
		}
	}
	statusShow(t, server, desktop, "Chess", false)
	chatDo(t, server, http.MethodDelete, laptop.token, "/v1/status/activity", nil, http.StatusOK)
	showing("Chess", "the laptop has sharing off")
	chatDo(t, server, http.MethodPost, laptop.token, "/v1/presence/goodbye", nil, http.StatusNoContent)
	showing("Chess", "the laptop was closed")

	// The latest change is shown, and repeats do not take turns.
	statusShow(t, server, laptop, "Go", false)
	showing("Go", "the laptop started something")
	stream := server.events.subscribe("observer")
	statusShow(t, server, desktop, "Chess", true)
	statusShow(t, server, laptop, "Go", true)
	showing("Go", "both repeat")
	if got := statusUpdates(t, stream); got != 0 {
		t.Fatalf("repeats should not be announced, got %d", got)
	}
	chatDo(t, server, http.MethodPost, laptop.token, "/v1/auth/logout", nil, http.StatusNoContent)
	showing("", "the laptop signed out")
	statusShow(t, server, desktop, "Chess", true)
	showing("Chess", "the desktop's repeat fills in")
}

func TestSigningADeviceOutEndsItsActivity(t *testing.T) {
	server, desktop, _, _ := chatPair(t)
	laptop := statusDevice(t, server, desktop)
	statusOnline(t, server, desktop, laptop)
	statusShow(t, server, laptop, "Chess", false)
	stream := server.events.subscribe("observer")
	chatDo(t, server, http.MethodDelete, desktop.token, "/v1/auth/sessions/"+testSessionPublicID(server, laptop.token), nil, http.StatusOK)
	if own := statusHome(t, server, desktop).Status; own.ActivityName != "" {
		t.Fatalf("a device signed out from elsewhere still shows %q", own.ActivityName)
	}
	if got := statusUpdates(t, stream, "Chess"); got != 1 {
		t.Fatalf("friends should be told once, got %d", got)
	}
}

func TestLeavingASpaceForgetsItsStatusChoice(t *testing.T) {
	server, aliceToken := newTestServer(t)
	alice := chatAlice(t, server, aliceToken)
	carol := chatNewPerson(t, server, "carol")
	tree := chatNewTree(t, server, alice, "Studio", carol)
	statusShareChoice(t, server, carol, tree.id, map[string]bool{"shareStatus": true, "shareActivity": true})
	chatDo(t, server, http.MethodPost, carol.token, "/v1/trees/"+tree.id+"/leave", nil, http.StatusNoContent)
	chatDo(t, server, http.MethodPost, carol.token, "/v1/trees/"+tree.id+"/share-status", map[string]bool{"shareStatus": true}, http.StatusNotFound)
	chatDo(t, server, http.MethodPost, alice.token, "/v1/trees/"+tree.id+"/members", map[string]string{"username": "carol"}, http.StatusCreated)
	if viewer := statusTree(t, server, carol, tree.id).Viewer; viewer.ShareStatus || viewer.ShareActivity {
		t.Fatalf("coming back should start with sharing off: %+v", viewer)
	}
}

func TestStatusEmojiIsExactlyOneEmoji(t *testing.T) {
	for _, emoji := range []string{
		"🎧", "👩🏽‍💻", "🇮🇷", "1️⃣", "#️⃣", "❤️", "☺️", "👨‍👩‍👧", "🧑🏻‍❤️‍💋‍🧑🏼", "🏳️‍🌈", "🏴\U000e0067\U000e0062\U000e0073\U000e0063\U000e0074\U000e007f",
		// Raven's picker offers these, though Unicode files them as punctuation, a letter or a sign.
		"‼️", "⁉️", "〰️", "〽️", "ℹ️", "©️", "®️", "™️", "↔️", "Ⓜ️", "㊗️",
	} {
		if got, err := cleanStatusEmoji(" " + emoji + " "); err != nil || got != emoji {
			t.Errorf("%q should be one emoji: %q %v", emoji, got, err)
		}
	}
	for _, text := range []string{
		"a", "hi", "7", "$$$", "<+>", "ⓗⓔⓛⓛⓞ", "🅵🆄🅽", "🎧🎧", "🎧 🎧", "👍1️⃣", "0912345678\u20e3", "\u20e3",
		"🇮", "🇮🇷🇮🇷", "\u202e", "\u200b", "\u200d", "\ufe0f", "🎧\u200d", "🏽‍", "あ", "\xff",
	} {
		if got, err := cleanStatusEmoji(text); err == nil {
			t.Errorf("%q is not one emoji, but was kept as %q", text, got)
		}
	}
}

// statusUpdates drains what a stream has received, and fails if any of it says whose
// status changed or what it says.
func statusUpdates(t *testing.T, stream *streamClient, secrets ...string) int {
	t.Helper()
	count := 0
	for {
		select {
		case frame := <-stream.frames:
			var update map[string]any
			if err := json.Unmarshal(frame.data, &update); err != nil {
				t.Fatal(err)
			}
			if update["type"] != "presence.changed" || update["at"] == nil || len(update) != 2 {
				t.Fatalf("a status change should say only that something changed: %s", frame.data)
			}
			for _, secret := range secrets {
				if strings.Contains(string(frame.data), secret) {
					t.Fatalf("the update gives away %q: %s", secret, frame.data)
				}
			}
			count++
		default:
			return count
		}
	}
}

func TestStatusChangesAreAnnouncedOnceAndNameNobody(t *testing.T) {
	server, aliceToken := newTestServer(t)
	alice := chatAlice(t, server, aliceToken)
	tree := chatNewTree(t, server, alice, "Studio")
	statusOnline(t, server, alice)
	stream := server.events.subscribe("observer")
	clears := time.Now().Add(time.Hour).UTC().Format(time.RFC3339)
	for _, step := range []struct {
		what, method, path string
		body               any
		want               int
	}{
		{"clearing nothing", http.MethodDelete, "/v1/status", nil, 0},
		{"an empty line over nothing", http.MethodPost, "/v1/status", map[string]string{"text": " "}, 0},
		{"a new line", http.MethodPost, "/v1/status", map[string]string{"text": "Mixing", "emoji": "🎧"}, 1},
		{"the same line", http.MethodPost, "/v1/status", map[string]string{"text": "Mixing", "emoji": "🎧"}, 0},
		{"another emoji", http.MethodPost, "/v1/status", map[string]string{"text": "Mixing", "emoji": "🎛️"}, 1},
		{"a clearing time", http.MethodPost, "/v1/status", map[string]string{"text": "Mixing", "emoji": "🎛️", "clearsAt": clears}, 1},
		{"the same clearing time", http.MethodPost, "/v1/status", map[string]string{"text": "Mixing", "emoji": "🎛️", "clearsAt": clears}, 0},
		{"no clearing time", http.MethodPost, "/v1/status", map[string]string{"text": "Mixing", "emoji": "🎛️"}, 1},
		{"clearing no activity", http.MethodDelete, "/v1/status/activity", nil, 0},
		{"an activity", http.MethodPost, "/v1/status/activity", map[string]string{"kind": "using", "name": "Blender"}, 1},
		{"the same activity", http.MethodPost, "/v1/status/activity", map[string]string{"kind": "using", "name": "Blender"}, 0},
		{"another verb", http.MethodPost, "/v1/status/activity", map[string]string{"kind": "playing", "name": "Blender"}, 1},
		{"clearing the activity", http.MethodDelete, "/v1/status/activity", nil, 1},
		{"an emptied line", http.MethodPost, "/v1/status", map[string]string{}, 1},
		{"a space left off", http.MethodPost, "/v1/trees/" + tree.id + "/share-status", map[string]bool{"shareStatus": false}, 0},
		{"a space turned on", http.MethodPost, "/v1/trees/" + tree.id + "/share-status", map[string]bool{"shareStatus": true}, 1},
		{"a space still on", http.MethodPost, "/v1/trees/" + tree.id + "/share-status", map[string]bool{"shareStatus": true}, 0},
		{"its activity turned on", http.MethodPost, "/v1/trees/" + tree.id + "/share-status", map[string]bool{"shareActivity": true}, 1},
		{"both as they are", http.MethodPost, "/v1/trees/" + tree.id + "/share-status", map[string]bool{"shareStatus": true, "shareActivity": true}, 0},
		{"both turned off", http.MethodPost, "/v1/trees/" + tree.id + "/share-status", map[string]bool{"shareStatus": false, "shareActivity": false}, 1},
	} {
		chatDo(t, server, step.method, alice.token, step.path, step.body, http.StatusOK)
		if got := statusUpdates(t, stream, alice.user.ID, "alice", "Mixing", "Blender", tree.id); got != step.want {
			t.Errorf("%s: %d updates, want %d", step.what, got, step.want)
		}
	}
	if own := statusHome(t, server, alice).Status; own != (OwnStatus{}) {
		t.Fatalf("everything was cleared: %+v", own)
	}
}

func TestMaintenanceEndsWhatLapsedAndAnnouncesALineThatCleared(t *testing.T) {
	server, aliceToken := newTestServer(t)
	alice := chatAlice(t, server, aliceToken)
	statusOnline(t, server, alice)
	now := time.Now().UTC()
	chatDo(t, server, http.MethodPost, alice.token, "/v1/status", map[string]string{"text": "Back soon", "clearsAt": now.Add(20 * time.Second).Format(time.RFC3339Nano)}, http.StatusOK)
	chatDo(t, server, http.MethodPost, alice.token, "/v1/status/activity", map[string]string{"kind": "using", "name": "Blender"}, http.StatusOK)
	stored := func() (text, activity string) {
		t.Helper()
		if err := server.db.QueryRow(`SELECT text, activity_name FROM user_status WHERE user_id = ?`, alice.user.ID).Scan(&text, &activity); err != nil {
			t.Fatal(err)
		}
		return text, activity
	}
	stream := server.events.subscribe("observer")

	server.runMaintenance(now)
	if text, activity := stored(); text != "Back soon" || activity != "Blender" || statusUpdates(t, stream) != 0 {
		t.Fatalf("nothing was due yet: %q %q", text, activity)
	}
	// The line's time passes while the person is still online.
	server.runMaintenance(now.Add(30 * time.Second))
	if text, activity := stored(); text != "" || activity != "Blender" {
		t.Fatalf("only the line was due: %q %q", text, activity)
	}
	if got := statusUpdates(t, stream, alice.user.ID, "Back soon"); got != 1 {
		t.Fatalf("a line that cleared itself should be announced once, got %d", got)
	}
	// Then their app goes quiet.
	server.runMaintenance(now.Add(activityTTL + time.Minute))
	if _, activity := stored(); activity != "" {
		t.Fatalf("a lapsed session should end the activity, still %q", activity)
	}
}

func TestStatusChangesAreLimitedButClearingIsNot(t *testing.T) {
	server, alice, bob, _ := chatPair(t)
	set := func(person chatPerson, path string, body any) int {
		t.Helper()
		status, _, _, err := chatCall(server, http.MethodPost, person.token, path, body)
		if err != nil {
			t.Fatal(err)
		}
		return status
	}
	line := map[string]string{"text": "Mixing"}
	for i := 0; i < statusChangesPerMinute; i++ {
		if got := set(alice, "/v1/status", line); got != http.StatusOK {
			t.Fatalf("change %d: %d", i, got)
		}
	}
	if got := set(alice, "/v1/status", line); got != http.StatusTooManyRequests {
		t.Fatalf("one change too many: %d", got)
	}
	// Nobody else is held up, nor is anything else of theirs, and clearing always works.
	if got := set(bob, "/v1/status", line); got != http.StatusOK {
		t.Fatalf("another person: %d", got)
	}
	if got := set(alice, "/v1/status/activity", map[string]string{"kind": "using", "name": "Blender"}); got != http.StatusOK {
		t.Fatalf("the activity is counted apart: %d", got)
	}
	chatDo(t, server, http.MethodDelete, alice.token, "/v1/status", nil, http.StatusOK)
	chatDo(t, server, http.MethodDelete, alice.token, "/v1/status/activity", nil, http.StatusOK)
	if own := statusHome(t, server, alice).Status; own != (OwnStatus{}) {
		t.Fatalf("clearing should not be held up: %+v", own)
	}
}

func TestAccountExportHoldsYourStatusAndNobodyElses(t *testing.T) {
	server, alice, bob, _ := chatPair(t)
	shared := chatNewTree(t, server, alice, "Studio", bob)
	chatNewTree(t, server, alice, "Elsewhere")
	statusOnline(t, server, alice, bob)
	statusShareChoice(t, server, alice, shared.id, map[string]bool{"shareActivity": true})
	statusShare(t, server, bob, shared.id, true)
	chatDo(t, server, http.MethodPost, alice.token, "/v1/status", map[string]string{"text": "Mixing tonight"}, http.StatusOK)
	chatDo(t, server, http.MethodPost, bob.token, "/v1/status", map[string]string{"text": "Bob is fishing"}, http.StatusOK)
	chatDo(t, server, http.MethodPost, bob.token, "/v1/status/activity", map[string]string{"kind": "playing", "name": "Chess"}, http.StatusOK)
	if got := statusOfFriend(t, server, alice, bob.user.ID); got == nil || got.Text != "Bob is fishing" {
		t.Fatalf("alice can see bob's status, so the export could hold it: %+v", got)
	}

	status, raw, _, err := chatCall(server, http.MethodGet, alice.token, "/v1/account/export", nil)
	if err != nil || status != http.StatusOK {
		t.Fatalf("export: status %d err %v", status, err)
	}
	files := readExportZip(t, raw)
	var account struct {
		Status OwnStatus `json:"status"`
	}
	if err := json.Unmarshal(files["account.json"], &account); err != nil || account.Status.Text != "Mixing tonight" {
		t.Fatalf("the export should hold your own status: %+v %v", account.Status, err)
	}
	var spaces struct {
		Trees []struct {
			Name          string `json:"name"`
			ShareStatus   bool   `json:"shareStatus"`
			ShareActivity bool   `json:"shareActivity"`
		} `json:"trees"`
	}
	if err := json.Unmarshal(files["trees.json"], &spaces); err != nil {
		t.Fatal(err)
	}
	choices := map[string][2]bool{}
	for _, tree := range spaces.Trees {
		choices[tree.Name] = [2]bool{tree.ShareStatus, tree.ShareActivity}
	}
	if len(choices) != 2 || choices["Studio"] != [2]bool{false, true} || choices["Elsewhere"] != [2]bool{} {
		t.Fatalf("the export should hold each space's choice: %v", choices)
	}
	for name, content := range files {
		if strings.Contains(string(content), "Bob is fishing") || strings.Contains(string(content), "Chess") {
			t.Fatalf("%s holds a friend's status", name)
		}
	}
}

func TestDeletingAnAccountRemovesItsStatus(t *testing.T) {
	server, _, bob, _ := chatPair(t)
	chatDo(t, server, http.MethodPost, bob.token, "/v1/status", map[string]string{"text": "Fishing"}, http.StatusOK)
	chatDo(t, server, http.MethodPost, bob.token, "/v1/account/delete", deleteAccountBody(bob.user, "keep"), http.StatusNoContent)
	var left int
	if err := server.db.QueryRow(`SELECT COUNT(*) FROM user_status WHERE user_id = ?`, bob.user.ID).Scan(&left); err != nil || left != 0 {
		t.Fatalf("the status should go with the account: %d left, %v", left, err)
	}
}

func TestAStatusCannotRearrangeWhatIsAroundIt(t *testing.T) {
	for given, want := range map[string]string{
		"\u202erenwO":            "renwO",
		"a\u2066b\u2069c\u202ad": "abcd",
		"\u202e\u200b":           "",
		"\u200f \u200b":          "",
		"می\u200cخواهم":          "می\u200cخواهم",
		"\u200fسلام!":            "\u200fسلام!",
	} {
		if got, err := cleanStatusText(given); err != nil || got != want {
			t.Errorf("%q became %q, want %q (%v)", given, got, want, err)
		}
	}
	if _, err := cleanStatusText("a\xffb"); err == nil {
		t.Error("broken text should be refused")
	}
}
