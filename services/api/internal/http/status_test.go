package http

import (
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

func statusShare(t *testing.T, server *Server, person chatPerson, treeID string, share bool) {
	t.Helper()
	chatDo(t, server, http.MethodPost, person.token, "/v1/trees/"+treeID+"/share-status", map[string]bool{"share": share}, http.StatusOK)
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
	for _, emoji := range []string{"🎧", "👩🏽‍💻", "🇮🇷", "1️⃣", "❤️"} {
		chatDo(t, server, http.MethodPost, alice.token, "/v1/status", map[string]string{"emoji": emoji}, http.StatusOK)
	}
	chatDo(t, server, http.MethodPost, alice.token, "/v1/status", map[string]string{"text": strings.Repeat("ب", 80)}, http.StatusOK)

	for _, body := range []map[string]string{
		{"kind": "doing", "name": "Blender"},
		{"kind": "using", "name": ""},
		{"kind": "using", "name": strings.Repeat("a", 65)},
	} {
		chatDo(t, server, http.MethodPost, alice.token, "/v1/status/activity", body, http.StatusBadRequest)
	}
	chatDo(t, server, http.MethodPost, alice.token, "/v1/trees/nowhere/share-status", map[string]bool{"share": true}, http.StatusNotFound)
	chatDo(t, server, http.MethodPost, alice.token, "/v1/trees/nowhere/share-status", map[string]string{}, http.StatusBadRequest)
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

	// Going quiet without a goodbye.
	statusOnline(t, server, alice)
	chatDo(t, server, http.MethodPost, alice.token, "/v1/status/activity", map[string]string{"kind": "using", "name": "Blender"}, http.StatusOK)
	if err := server.clearLapsedActivities(time.Now().UTC()); err != nil {
		t.Fatal(err)
	}
	if own := statusHome(t, server, alice).Status; own.ActivityName != "Blender" {
		t.Fatalf("someone still online keeps their activity: %+v", own)
	}
	if err := server.clearLapsedActivities(time.Now().Add(2 * presenceHeartbeatTTL).UTC()); err != nil {
		t.Fatal(err)
	}
	if own := statusHome(t, server, alice).Status; own.ActivityName != "" {
		t.Fatalf("a lapsed session should end the activity: %+v", own)
	}
}

func TestLeavingASpaceForgetsItsStatusChoice(t *testing.T) {
	server, aliceToken := newTestServer(t)
	alice := chatAlice(t, server, aliceToken)
	carol := chatNewPerson(t, server, "carol")
	tree := chatNewTree(t, server, alice, "Studio", carol)
	statusShare(t, server, carol, tree.id, true)
	chatDo(t, server, http.MethodPost, carol.token, "/v1/trees/"+tree.id+"/leave", nil, http.StatusNoContent)
	chatDo(t, server, http.MethodPost, carol.token, "/v1/trees/"+tree.id+"/share-status", map[string]bool{"share": true}, http.StatusNotFound)
	chatDo(t, server, http.MethodPost, alice.token, "/v1/trees/"+tree.id+"/members", map[string]string{"username": "carol"}, http.StatusCreated)
	if statusTree(t, server, carol, tree.id).Viewer.ShareStatus {
		t.Fatal("coming back should start with sharing off")
	}
}
