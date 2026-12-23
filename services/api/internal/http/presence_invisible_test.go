package http

import (
	"net/http"
	"reflect"
	"testing"
)

// Someone Invisible must look exactly like someone offline to everyone but themselves,
// wherever another person's presence is sent.
func TestInvisibleLooksOfflineToEveryoneElse(t *testing.T) {
	server, aliceToken := newTestServer(t)
	alice := chatAlice(t, server, aliceToken)
	bob := chatNewPerson(t, server, "bob")
	owner := chatNewPerson(t, server, "olga")
	chatBefriend(t, server, alice, bob)
	tree := chatNewTree(t, server, owner, "Studio", alice)
	nestID := createTestNest(t, server, aliceToken, "/v1/nests/temporary", "Temp")

	friendSeen := func() Friend {
		t.Helper()
		type page struct {
			Friends []Friend `json:"friends"`
		}
		got := chatDecode[page](t, chatDo(t, server, http.MethodGet, bob.token, "/v1/friends", nil, http.StatusOK))
		if len(got.Friends) != 1 {
			t.Fatalf("friends = %+v", got.Friends)
		}
		return got.Friends[0]
	}
	memberSeen := func(viewer chatPerson) TreeMember {
		t.Helper()
		for _, member := range statusTree(t, server, viewer, tree.id).Members {
			if member.UserID == alice.user.ID {
				return member
			}
		}
		t.Fatal("alice is not in the space")
		return TreeMember{}
	}
	// What the owner gets back from acting on someone.
	memberAnswered := func() TreeMember {
		t.Helper()
		type answer struct {
			Member TreeMember `json:"member"`
		}
		return chatDecode[answer](t, chatDo(t, server, http.MethodPost, owner.token, "/v1/trees/"+tree.id+"/members/"+alice.user.ID+"/role", map[string]string{"role": "member"}, http.StatusOK)).Member
	}

	statusOnline(t, server, alice)
	if got := memberSeen(owner); got.PresenceState != "available" {
		t.Fatalf("someone online should be seen online: %+v", got)
	}
	chatDo(t, server, http.MethodPost, alice.token, "/v1/presence/goodbye", nil, http.StatusNoContent)
	offlineFriend, offlineMember, offlineAnswer := friendSeen(), memberSeen(owner), memberAnswered()

	// With the room they are in, as the app sends it during a call.
	chatDo(t, server, http.MethodPost, alice.token, "/v1/presence", map[string]any{"state": "invisible", "reachability": "unavailable", "activeNestId": nestID}, http.StatusOK)
	if got := friendSeen(); !reflect.DeepEqual(got, offlineFriend) {
		t.Fatalf("a friend can tell Invisible from offline:\n%+v\n%+v", got, offlineFriend)
	}
	if got := memberSeen(owner); !reflect.DeepEqual(got, offlineMember) {
		t.Fatalf("a space's owner can tell Invisible from offline:\n%+v\n%+v", got, offlineMember)
	}
	if got := memberAnswered(); !reflect.DeepEqual(got, offlineAnswer) {
		t.Fatalf("acting on someone tells Invisible from offline:\n%+v\n%+v", got, offlineAnswer)
	}

	// They still see their own choice.
	if got := memberSeen(alice); got.PresenceState != "invisible" || got.ActiveNestID == nil {
		t.Fatalf("your own row should say Invisible: %+v", got)
	}
	if own := statusHome(t, server, alice).Presence; own.State != "invisible" {
		t.Fatalf("home should say you are Invisible: %+v", own)
	}
}
