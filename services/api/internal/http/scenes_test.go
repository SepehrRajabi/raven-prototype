package http

import (
	"bytes"
	"encoding/json"
	"net/http"
	"testing"
)

type sceneFixture struct {
	server                  *Server
	alice, bob, carol, mona string
	nest                    string
}

// newSceneFixture is an open room in a tree with the bedroom scene. Bob and Carol are in
// its call, Alice owns the tree and Mona moderates it; neither of them is in the call.
func newSceneFixture(t *testing.T) sceneFixture {
	t.Helper()
	server, alice := newTestServer(t)
	_, bob := createTestUser(t, server, "bob")
	_, carol := createTestUser(t, server, "carol")
	_, mona := createTestUser(t, server, "mona")
	tree := createTestTree(t, server, alice, "Home")
	base := "/v1/trees/" + tree
	postJSON(t, server, alice, base+"/members", map[string]string{"username": "bob"}, http.StatusCreated)
	postJSON(t, server, alice, base+"/members", map[string]string{"username": "carol"}, http.StatusCreated)
	postJSON(t, server, alice, base+"/members", map[string]string{"username": "mona", "role": "moderator"}, http.StatusCreated)
	var created struct {
		Nest Nest `json:"nest"`
	}
	if err := json.Unmarshal(postJSON(t, server, alice, base+"/nests", map[string]string{"name": "Den"}, http.StatusCreated), &created); err != nil {
		t.Fatal(err)
	}
	f := sceneFixture{server: server, alice: alice, bob: bob, carol: carol, mona: mona, nest: created.Nest.ID}
	f.setScene(t, mona, "bedroom", http.StatusOK)
	for _, token := range []string{bob, carol} {
		postJSON(t, server, token, f.path("/join"), nil, http.StatusOK)
		postJSON(t, server, token, f.path("/session/join"), nil, http.StatusOK)
	}
	return f
}

func (f sceneFixture) path(suffix string) string { return "/v1/nests/" + f.nest + suffix }

func (f sceneFixture) setScene(t *testing.T, token, scene string, status int) Nest {
	t.Helper()
	var payload struct {
		Nest Nest `json:"nest"`
	}
	raw := postJSON(t, f.server, token, f.path("/settings"), map[string]string{"scene": scene}, status)
	if status == http.StatusOK {
		if err := json.Unmarshal(raw, &payload); err != nil {
			t.Fatal(err)
		}
	}
	return payload.Nest
}

func (f sceneFixture) sit(t *testing.T, token, place string, status int) {
	t.Helper()
	postJSON(t, f.server, token, f.path("/session/state"), map[string]string{"place": place}, status)
}

func (f sceneFixture) places(t *testing.T) (bob, carol string) {
	t.Helper()
	people := sessionParticipants(t, f.server, f.bob, f.nest)
	return participantByUsername(t, people, "bob").Place, participantByUsername(t, people, "carol").Place
}

func TestNestCarriesItsScene(t *testing.T) {
	f := newSceneFixture(t)
	var payload struct {
		Nest Nest `json:"nest"`
	}
	raw := getJSON(t, f.server, f.bob, f.path(""), http.StatusOK)
	if err := json.Unmarshal(raw, &payload); err != nil {
		t.Fatal(err)
	}
	if payload.Nest.Scene == nil || *payload.Nest.Scene != "bedroom" {
		t.Fatalf("scene = %v", payload.Nest.Scene)
	}
	// Turning it off sends null, so a client still sees the key.
	if nest := f.setScene(t, f.alice, "", http.StatusOK); nest.Scene != nil {
		t.Fatalf("scene should be off, got %q", *nest.Scene)
	}
	raw = getJSON(t, f.server, f.bob, f.path(""), http.StatusOK)
	if !bytes.Contains(raw, []byte(`"scene":null`)) {
		t.Fatalf("scene key should always be sent: %s", raw)
	}
}

func TestOnlyRoomRunnersChooseAKnownScene(t *testing.T) {
	f := newSceneFixture(t)
	f.setScene(t, f.carol, "", http.StatusForbidden)
	f.setScene(t, f.mona, "castle", http.StatusBadRequest)

	// A room outside a tree has no scene.
	nestID := createTestNest(t, f.server, f.alice, "/v1/nests/temporary", "Quick call")
	postJSON(t, f.server, f.alice, "/v1/nests/"+nestID+"/settings", map[string]string{"scene": "bedroom"}, http.StatusBadRequest)
}

func TestTakingChangingAndLeavingAPlace(t *testing.T) {
	f := newSceneFixture(t)
	f.sit(t, f.bob, "armchair", http.StatusOK)
	if bob, carol := f.places(t); bob != "armchair" || carol != "" {
		t.Fatalf("places = %q, %q", bob, carol)
	}

	// One person per place; the one who asked second stays where they were.
	f.sit(t, f.carol, "armchair", http.StatusConflict)
	if _, carol := f.places(t); carol != "" {
		t.Fatalf("carol should still be standing, got %q", carol)
	}

	f.sit(t, f.bob, "bed", http.StatusOK)
	f.sit(t, f.carol, "armchair", http.StatusOK)
	if bob, carol := f.places(t); bob != "bed" || carol != "armchair" {
		t.Fatalf("places = %q, %q", bob, carol)
	}

	// Back in a bit keeps the seat.
	postJSON(t, f.server, f.bob, f.path("/session/state"), map[string]bool{"away": true}, http.StatusOK)
	if bob, _ := f.places(t); bob != "bed" {
		t.Fatalf("stepping away should keep the seat, got %q", bob)
	}

	f.sit(t, f.bob, "", http.StatusOK)
	if bob, _ := f.places(t); bob != "" {
		t.Fatalf("bob should stand, got %q", bob)
	}
	f.sit(t, f.bob, "Not A Place", http.StatusBadRequest)

	// Leaving keeps no trace of where anyone sat.
	postJSON(t, f.server, f.carol, f.path("/session/leave"), nil, http.StatusOK)
	var kept int
	if err := f.server.db.QueryRow(`SELECT COUNT(*) FROM session_participants WHERE nest_id = ? AND place IS NOT NULL`, f.nest).Scan(&kept); err != nil {
		t.Fatal(err)
	}
	if kept != 0 {
		t.Fatalf("a place should not outlive the call: %d rows", kept)
	}
	postJSON(t, f.server, f.carol, f.path("/session/join"), nil, http.StatusOK)
	if _, carol := f.places(t); carol != "" {
		t.Fatalf("rejoining should arrive standing, got %q", carol)
	}
}

func TestChangingTheSceneStandsEveryoneUp(t *testing.T) {
	f := newSceneFixture(t)
	f.sit(t, f.bob, "bed", http.StatusOK)

	// Saving the same scene keeps people where they sit.
	f.setScene(t, f.mona, "bedroom", http.StatusOK)
	if bob, _ := f.places(t); bob != "bed" {
		t.Fatalf("same scene should keep the seat, got %q", bob)
	}

	f.setScene(t, f.mona, "", http.StatusOK)
	if bob, _ := f.places(t); bob != "" {
		t.Fatalf("turning the scene off should stand bob up, got %q", bob)
	}
	f.sit(t, f.bob, "bed", http.StatusBadRequest)
}
