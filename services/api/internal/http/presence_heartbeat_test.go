package http

import (
	"net/http"
	"testing"
)

// A heartbeat reads the presence, then writes. Choosing Invisible in between must win:
// each case below reads first, chooses Invisible, then lets the heartbeat write.
func TestHeartbeatNeverUndoesAChoiceMadeWhileItRan(t *testing.T) {
	cases := []struct {
		name          string
		before        map[string]any
		stale         bool
		nestHeartbeat bool
	}{
		{name: "online and staying online", before: map[string]any{"state": "available", "reachability": "open"}, nestHeartbeat: false},
		{name: "coming back online", before: nil, nestHeartbeat: false},
		{name: "leaving a call the app is no longer in", before: map[string]any{"state": "in_nest", "reachability": "focused"}, stale: true, nestHeartbeat: false},
		{name: "in a call", before: map[string]any{"state": "in_nest", "reachability": "focused"}, nestHeartbeat: true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			server, token := newTestServer(t)
			user := currentTestUser(t, server, "alice")
			if tc.before != nil {
				body := tc.before
				if body["state"] == "in_nest" {
					body["activeNestId"] = createTestNest(t, server, token, "/v1/nests/temporary", "Temp")
				}
				postJSON(t, server, token, "/v1/presence", body, http.StatusOK)
			}
			if tc.stale {
				if _, err := server.db.Exec(`UPDATE user_presence SET updated_at = '2000-01-01T00:00:00Z' WHERE user_id = ?`, user.ID); err != nil {
					t.Fatal(err)
				}
			}

			read, err := server.storedPresenceForUser(user)
			if err != nil {
				t.Fatal(err)
			}
			postJSON(t, server, token, "/v1/presence", map[string]string{"state": "invisible", "reachability": "unavailable"}, http.StatusOK)
			presence, err := server.applyPresenceHeartbeat(user, read, tc.nestHeartbeat)
			if err != nil {
				t.Fatal(err)
			}
			if presence.State != "invisible" || presence.Reachability != "unavailable" {
				t.Fatalf("the heartbeat undid Invisible: %+v", presence)
			}
			stored, err := server.storedPresenceForUser(user)
			if err != nil {
				t.Fatal(err)
			}
			if stored.State != "invisible" {
				t.Fatalf("stored presence = %+v, want invisible", stored)
			}
		})
	}
}

// Without anything in between, a heartbeat still does its job.
func TestHeartbeatStillBringsSomeoneBackAndKeepsThemFresh(t *testing.T) {
	server, token := newTestServer(t)
	user := currentTestUser(t, server, "alice")

	read, err := server.storedPresenceForUser(user)
	if err != nil {
		t.Fatal(err)
	}
	presence, err := server.applyPresenceHeartbeat(user, read, false)
	if err != nil {
		t.Fatal(err)
	}
	if presence.State != "available" || presence.Reachability != "around" {
		t.Fatalf("a first heartbeat should bring someone online, got %+v", presence)
	}

	postJSON(t, server, token, "/v1/presence", map[string]string{"state": "dnd", "reachability": "unavailable"}, http.StatusOK)
	if _, err := server.db.Exec(`UPDATE user_presence SET updated_at = '2000-01-01T00:00:00Z' WHERE user_id = ?`, user.ID); err != nil {
		t.Fatal(err)
	}
	read, err = server.storedPresenceForUser(user)
	if err != nil {
		t.Fatal(err)
	}
	presence, err = server.applyPresenceHeartbeat(user, read, false)
	if err != nil {
		t.Fatal(err)
	}
	if presence.State != "dnd" || presence.Reachability != "unavailable" {
		t.Fatalf("a heartbeat should bring back the state that was chosen, got %+v", presence)
	}
}
