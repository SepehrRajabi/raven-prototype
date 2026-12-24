package http

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"raven/services/api/internal/auth"

	"github.com/livekit/protocol/livekit"
)

func seatedIn(t *testing.T, s *Server, nestID, userID string) bool {
	t.Helper()
	inside, err := s.hasOpenNestActivity(userID, nestID)
	if err != nil {
		t.Fatal(err)
	}
	return inside
}

func openEveryEntry(s *Server, opened *[]string) {
	s.updateLiveKitEntry = func(_ context.Context, req *livekit.UpdateParticipantRequest) (*livekit.ParticipantInfo, error) {
		*opened = append(*opened, req.Identity)
		return &livekit.ParticipantInfo{Sid: "PA_" + req.Identity, Permission: req.Permission}, nil
	}
}

func TestEnteringWithPresenceRegistersInOneRequest(t *testing.T) {
	f := newDoorFixture(t)
	ownerID := testUserID(t, f.server, "alice")
	postJSON(t, f.server, f.alice, f.path("/join"), nil, http.StatusOK)
	held := heldTestParticipants(t, f, f.alice, ownerID)
	f.server.listLiveKitParticipants = func(context.Context, string) ([]*livekit.ParticipantInfo, error) { return held, nil }
	postJSON(t, f.server, f.alice, f.path("/entry-notice?held=1"), nil, http.StatusOK)
	matureEntryNotice(f.server, f.nest, ownerID)
	var opened []string
	openEveryEntry(f.server, &opened)

	body := map[string]any{"presence": map[string]string{"state": "in_nest", "reachability": "around"}}
	var reply struct{ Session SessionSummary }
	if err := json.Unmarshal(postJSON(t, f.server, f.alice, f.path("/enter"), body, http.StatusOK), &reply); err != nil {
		t.Fatal(err)
	}
	if !sessionHasViewer(reply.Session, ownerID) || !seatedIn(t, f.server, f.nest, ownerID) {
		t.Fatalf("entering did not seat the caller: %+v", reply.Session)
	}
	var activeNest *string
	if err := f.server.db.QueryRow(`SELECT active_nest_id FROM user_presence WHERE user_id = ?`, ownerID).Scan(&activeNest); err != nil || activeNest == nil || *activeNest != f.nest {
		t.Fatalf("presence does not name the call: %v %v", activeNest, err)
	}

	// The answer was lost and the client asks again.
	postJSON(t, f.server, f.alice, f.path("/enter"), body, http.StatusOK)
	if len(opened) != 3 {
		t.Fatalf("a repeated request opened connections again: %v", opened)
	}
	postJSON(t, f.server, f.alice, f.path("/enter"), map[string]any{"presence": map[string]string{"state": "nonsense"}}, http.StatusBadRequest)
}

func TestVoiceEntersWithoutVideo(t *testing.T) {
	f := newDoorFixture(t)
	ownerID := testUserID(t, f.server, "alice")
	postJSON(t, f.server, f.alice, f.path("/join"), nil, http.StatusOK)
	held := heldTestParticipants(t, f, f.alice, ownerID)
	// Only the viewer is up beside the voice; the camera connection is still being made.
	connected := []*livekit.ParticipantInfo{held[0], held[1]}
	f.server.listLiveKitParticipants = func(context.Context, string) ([]*livekit.ParticipantInfo, error) { return connected, nil }
	var opened []string
	openEveryEntry(f.server, &opened)
	voice := map[string]any{"video": false}

	postJSON(t, f.server, f.alice, f.path("/entry-notice?held=1"), nil, http.StatusConflict)
	postJSON(t, f.server, f.alice, f.path("/entry-notice?held=1"), voice, http.StatusOK)
	matureEntryNotice(f.server, f.nest, ownerID)
	postJSON(t, f.server, f.alice, f.path("/enter"), nil, http.StatusConflict)
	postJSON(t, f.server, f.alice, f.path("/enter"), voice, http.StatusNoContent)
	if len(opened) != 1 || opened[0] != ownerID+"#audio" {
		t.Fatalf("opened %v, want the voice connection only", opened)
	}
	// Video now connects as an ordinary participant of the call.
	postJSON(t, f.server, f.alice, f.path("/livekit-token?identity=video"), nil, http.StatusOK)

	// Without a voice connection there is nothing to enter with.
	postJSON(t, f.server, f.bob, f.path("/entry-notice?held=1"), voice, http.StatusConflict)
}

func TestSessionJoinTakesPresenceWithIt(t *testing.T) {
	server, token := newTestServer(t)
	nestID := createTestNest(t, server, token, "/v1/nests/persistent", "Persistent")
	postJSON(t, server, token, "/v1/nests/"+nestID+"/session/join",
		map[string]any{"presence": map[string]string{"state": "in_nest", "reachability": "around"}}, http.StatusOK)
	var present int
	if err := server.db.QueryRow(`SELECT COUNT(*) FROM nest_presence WHERE nest_id = ? AND left_at IS NULL`, nestID).Scan(&present); err != nil || present != 1 {
		t.Fatalf("presence rows = %d, %v", present, err)
	}
}

func TestAConnectedListenerIsShownInTheCall(t *testing.T) {
	f := newVoiceRooms(t)
	s := f.server
	recorder := recorderFor(t, s)
	joinCall(t, s, f.carol.token, f.study)
	postJSON(t, s, f.bob.token, "/v1/nests/"+f.study+"/join", nil, http.StatusOK)
	bob := f.bob.user.ID
	open := auth.CallGrantsFor(auth.IdentityViewer, auth.VoiceLimits{}).Permission()
	listener := []*livekit.ParticipantInfo{{Identity: bob, Permission: open}}
	room := liveKitSessionName(f.study)

	s.reconcileLiveKitRoom(room, f.study, listener)
	if seatedIn(t, s, f.study, bob) {
		t.Fatal("someone still connecting was seated at first sight")
	}
	// Leaving between two checks does not start over.
	s.reconcileLiveKitRoom(room, f.study, nil)
	s.reconcileLiveKitRoom(room, f.study, listener)
	if !seatedIn(t, s, f.study, bob) {
		t.Fatal("a connected listener stayed hidden from the call")
	}
	if recorder.wasRemoved(f.study, bob) {
		t.Fatal("a listener who may be in the call was removed")
	}
}

func TestUnregisteredListenersAreForgotten(t *testing.T) {
	var listeners unregisteredListeners
	now := time.Now()
	if listeners.again("a", now) || !listeners.again("a", now.Add(time.Second)) {
		t.Fatal("the second sighting should count")
	}
	if listeners.again("a", now.Add(2*unregisteredListenerMemory)) {
		t.Fatal("an old sighting should be forgotten")
	}
}

func TestAHoldDoesNotPutOffAMute(t *testing.T) {
	f := newDoorFixture(t)
	postJSON(t, f.server, f.alice, f.path("/settings"), map[string]string{"door": "open"}, http.StatusOK)
	postJSON(t, f.server, f.carol, f.path("/join"), nil, http.StatusOK)
	postJSON(t, f.server, f.carol, f.path("/session/join"), nil, http.StatusOK)
	// Carol is talking in the call and asks for a held token beside it.
	held := heldTestParticipants(t, f, f.carol, f.carolID)
	room := liveKitSessionName(f.nest)
	recorder := recordPermissions(f.server)
	talking := &livekit.ParticipantInfo{
		Identity: f.carolID + "#audio", State: livekit.ParticipantInfo_ACTIVE,
		Permission: auth.CallGrantsFor(auth.IdentityAudio, auth.VoiceLimits{}).Permission(),
	}
	f.server.listLiveKitParticipants = func(context.Context, string) ([]*livekit.ParticipantInfo, error) {
		return []*livekit.ParticipantInfo{talking, held[0]}, nil
	}
	postJSON(t, f.server, f.alice, voicePath(f.nest, f.carolID), map[string]bool{"muted": true}, http.StatusOK)
	if got := recorder.forIdentity(room, f.carolID+"#audio"); got == nil || got.CanPublish {
		t.Fatalf("a hold kept a moderator's mute from the live connection: %+v", got)
	}
	if recorder.forIdentity(room, f.carolID) != nil {
		t.Fatal("the mute opened a connection that is still waiting to enter")
	}
}

func TestReconcileContinuesPastAFailedRoom(t *testing.T) {
	f := newDoorFixture(t)
	recorder := recorderFor(t, f.server)
	good := liveKitSessionName(f.nest)
	f.server.listLiveKitRooms = func(context.Context) ([]string, error) {
		return []string{liveKitSessionName("broken"), good}, nil
	}
	f.server.listLiveKitParticipants = func(_ context.Context, room string) ([]*livekit.ParticipantInfo, error) {
		if room != good {
			return nil, errors.New("unavailable")
		}
		return []*livekit.ParticipantInfo{{Identity: "stranger#audio", Permission: auth.CallGrantsFor(auth.IdentityAudio, auth.VoiceLimits{}).Permission()}}, nil
	}
	if err := f.server.reconcileLiveKit(context.Background()); err == nil {
		t.Fatal("the failed room was not reported")
	}
	if !recorder.wasRemoved(f.nest, "stranger#audio") {
		t.Fatal("rooms after the failed one were skipped")
	}
}

func TestAConnectedCallOutlivesTheHeartbeat(t *testing.T) {
	server, token := newTestServer(t)
	nestID := createTestNest(t, server, token, "/v1/nests/persistent", "Persistent")
	postJSON(t, server, token, "/v1/nests/"+nestID+"/session/join", nil, http.StatusOK)
	alice := aliceUserID(t, server)
	silence := func() {
		if _, err := server.db.Exec(`UPDATE session_participants SET last_seen_at = '2000-01-01T00:00:00Z' WHERE nest_id = ?`, nestID); err != nil {
			t.Fatal(err)
		}
	}
	state := livekit.ParticipantInfo_ACTIVE
	var listErr error
	server.listLiveKitParticipants = func(context.Context, string) ([]*livekit.ParticipantInfo, error) {
		return []*livekit.ParticipantInfo{{Identity: alice + "#audio", State: state}}, listErr
	}
	silence()
	if err := server.expireStaleNestActivity(); err != nil || !seatedIn(t, server, nestID, alice) {
		t.Fatalf("someone still talking was put out: %v", err)
	}
	state = livekit.ParticipantInfo_DISCONNECTED
	silence()
	if err := server.expireStaleNestActivity(); err != nil || seatedIn(t, server, nestID, alice) {
		t.Fatalf("someone who is gone was kept: %v", err)
	}
}

func TestNobodyIsRemovedWhileLiveKitCannotAnswer(t *testing.T) {
	f := newVoiceRooms(t)
	s := f.server
	joinCall(t, s, f.bob.token, f.study)
	bob := f.bob.user.ID
	s.listLiveKitParticipants = func(context.Context, string) ([]*livekit.ParticipantInfo, error) {
		return nil, errors.New("connection refused")
	}
	silentFor := func(d time.Duration) {
		at := time.Now().UTC().Add(-d).Format(time.RFC3339Nano)
		for _, table := range []string{"nest_presence", "session_participants"} {
			if _, err := s.db.Exec(`UPDATE `+table+` SET last_seen_at = ? WHERE nest_id = ?`, at, f.study); err != nil {
				t.Fatal(err)
			}
		}
	}
	silentFor(staleNestActivityTimeout + 10*time.Second)
	if err := s.expireStaleNestActivity(); err != nil || !seatedIn(t, s, f.study, bob) {
		t.Fatalf("someone left the call because LiveKit did not answer: %v", err)
	}
	silentFor(unansweredActivityTimeout + time.Second)
	if err := s.expireStaleNestActivity(); err != nil || seatedIn(t, s, f.study, bob) {
		t.Fatalf("a silent participant stayed for good: %v", err)
	}
}

func TestAnOldSeatDoesNotEndANewJoin(t *testing.T) {
	f := newVoiceRooms(t)
	s := f.server
	joinCall(t, s, f.bob.token, f.study)
	s.listLiveKitParticipants = func(context.Context, string) ([]*livekit.ParticipantInfo, error) { return nil, nil }
	for _, table := range []string{"nest_presence", "session_participants"} {
		if _, err := s.db.Exec(`UPDATE `+table+` SET last_seen_at = '2000-01-01T00:00:00Z' WHERE nest_id = ?`, f.study); err != nil {
			t.Fatal(err)
		}
	}
	// The app closed in the call, was started again and is joining when the clean-up runs.
	postJSON(t, s, f.bob.token, "/v1/nests/"+f.study+"/join", nil, http.StatusOK)
	if err := s.expireStaleNestActivity(); err != nil {
		t.Fatal(err)
	}
	postJSON(t, s, f.bob.token, "/v1/nests/"+f.study+"/session/join", nil, http.StatusOK)
}

func TestPreflightAnswersAreCached(t *testing.T) {
	server, _ := newTestServer(t)
	request := httptest.NewRequest(http.MethodOptions, "/v1/home", nil)
	request.Header.Set("Origin", "http://tauri.localhost")
	request.Header.Set("Access-Control-Request-Method", "GET")
	response, err := server.app.Test(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if got := response.Header.Get("Access-Control-Max-Age"); got != "7200" {
		t.Fatalf("Access-Control-Max-Age = %q", got)
	}
}
