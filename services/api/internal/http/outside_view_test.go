package http

import (
	"encoding/json"
	"go/ast"
	"go/parser"
	"go/token"
	"net/http"
	"os"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestOutsideViewRoutes(t *testing.T) {
	f := newVoiceRooms(t)
	s := f.server
	stubLiveKit(s)
	friend := chatNewPerson(t, s, "friend")
	stranger := chatNewPerson(t, s, "stranger")
	chatBefriend(t, s, f.alice, f.bob)
	chatBefriend(t, s, friend, f.bob)
	joinCall(t, s, f.bob.token, f.study)
	postJSON(t, s, f.bob.token, "/v1/presence", map[string]string{"state": "in_nest", "activeNestId": f.study}, http.StatusOK)
	postJSON(t, s, f.bob.token, f.at("/session/state"), map[string]bool{"away": true, "deafened": true}, http.StatusOK)

	viewers := []struct {
		name             string
		person           chatPerson
		inside, admitted bool
	}{
		{"inside", f.bob, true, true},
		{"owner", f.alice, false, true},
		{"moderator", f.mona, false, true},
		{"member", f.carol, false, true},
		{"friend outside the space", friend, false, false},
		{"stranger", stranger, false, false},
	}
	for _, names := range []bool{true, false} {
		if !names {
			postJSON(t, s, f.mona.token, f.at("/settings"), map[string]any{"outside": OutsideSettings{}}, http.StatusOK)
		}
		for _, viewer := range viewers {
			t.Run(viewer.name+"/names="+map[bool]string{true: "on", false: "off"}[names], func(t *testing.T) {
				check := func(raw []byte, list string) {
					t.Helper()
					var item map[string]json.RawMessage
					if err := json.Unmarshal(raw, &item); err != nil {
						t.Fatal(err)
					}
					var people []map[string]json.RawMessage
					if err := json.Unmarshal(item[list], &people); err != nil || people == nil {
						t.Fatalf("participants must be an array for existing clients: %s (%v)", raw, err)
					}
					if viewer.inside {
						if len(people) != 1 || string(people[0]["away"]) != "true" || string(people[0]["deafened"]) != "true" {
							t.Fatalf("inside markers unavailable: %s", raw)
						}
						return
					}
					if string(item["activeParticipantCount"]) != "1" {
						t.Fatalf("count: %s", raw)
					}
					if !names {
						if len(people) != 0 || item["currentSessionId"] != nil || item["id"] != nil && list == "participants" {
							t.Fatalf("count-only view disclosed a session or person: %s", raw)
						}
						return
					}
					if len(people) != 1 || len(people[0]) != 3 {
						t.Fatalf("outside fields: %s", raw)
					}
					person := people[0]
					if person["userId"] == nil || person["displayName"] == nil || person["joinedAt"] == nil {
						t.Fatalf("outside shape: %s", raw)
					}
					joined, err := time.Parse(time.RFC3339Nano, strings.Trim(string(person["joinedAt"]), "\""))
					if err != nil || joined != joined.Truncate(time.Minute) {
						t.Fatalf("outside joinedAt is not rounded: %s", raw)
					}
				}

				// Inventory of roster-bearing responses. A separate call-site test below
				// detects new consumers of the underlying session and presence reads.
				paths := []struct{ path, key string }{
					{"/v1/nests/launcher", "nests"},
					{"/v1/home", "activeNests"},
					{"/v1/trees/" + f.tree, "activeNests"},
				}
				for _, route := range paths {
					code := http.StatusOK
					if strings.HasPrefix(route.path, "/v1/trees/") && !viewer.admitted {
						code = http.StatusNotFound
					}
					body := getJSON(t, s, viewer.person.token, route.path, code)
					if code != http.StatusOK {
						continue
					}
					found := false
					items := chatDecode[map[string]json.RawMessage](t, body)
					for _, item := range chatDecode[[]json.RawMessage](t, items[route.key]) {
						if strings.Contains(string(item), `"id":"`+f.study+`"`) {
							found = true
							check(item, "currentParticipants")
						}
					}
					if found != viewer.admitted {
						t.Fatalf("%s room visibility = %v", route.path, found)
					}
				}
				code := http.StatusForbidden
				if viewer.admitted {
					code = http.StatusOK
				}
				raw := getJSON(t, s, viewer.person.token, f.at("/session"), code)
				if viewer.admitted {
					check(chatDecode[map[string]json.RawMessage](t, raw)["session"], "participants")
					history := chatDecode[NestHistory](t, getJSON(t, s, viewer.person.token, f.at("/history"), http.StatusOK))
					if (len(history.Events) > 0) != viewer.inside {
						t.Fatalf("active history: %+v", history)
					}
				}
			})
		}
	}
	for _, path := range []string{"/v1/friends", "/v1/home", "/v1/trees/" + f.tree} {
		raw := string(getJSON(t, s, f.alice.token, path, http.StatusOK))
		if strings.Contains(raw, `"activeNestId":"`+f.study) || !strings.Contains(raw, `"reachability":"around"`) {
			t.Fatalf("%s leaked the room or failed to show Around: %s", path, raw)
		}
	}
	if raw := getJSON(t, s, friend.token, "/v1/friends", http.StatusOK); strings.Contains(string(raw), f.study) {
		t.Fatalf("friend outside the space learned room id: %s", raw)
	}
}

func TestOutsideReportsAndPendingSettings(t *testing.T) {
	f := newVoiceRooms(t)
	s := f.server
	stubLiveKit(s)
	room := f.at("/settings")
	state := f.at("/session/state")
	ownerStream := s.events.subscribe(f.alice.user.ID)
	bobStream := s.events.subscribe(f.bob.user.ID)
	patch := func(token string, settings OutsideSettings) Nest {
		t.Helper()
		raw := postJSON(t, s, token, room, map[string]any{"outside": settings}, http.StatusOK)
		return chatDecode[struct{ Nest Nest }](t, raw).Nest
	}
	report := func(token string, signals map[string]bool, code int) {
		t.Helper()
		postJSON(t, s, token, state, map[string]any{"outside": signals}, code)
	}
	all := OutsideSettings{Names: true, Speaking: true, Muted: true, Camera: true, Screen: true}
	joinCall(t, s, f.bob.token, f.study)
	drainUpdates(t, ownerStream)
	drainUpdates(t, bobStream)
	postJSON(t, s, f.bob.token, room, map[string]any{"outside": all}, http.StatusForbidden)
	nest := patch(f.alice.token, all)
	if nest.Outside != (OutsideSettings{Names: true}) || nest.OutsidePending == nil || *nest.OutsidePending != all {
		t.Fatalf("expansion applied in an occupied room: %+v", nest)
	}
	owner := drainUpdates(t, ownerStream)
	inside := drainUpdates(t, bobStream)
	if hasUpdate(owner, "nest.outside_changed", f.study) || !hasUpdate(inside, "nest.outside_changed", f.study) {
		t.Fatal("outside settings notice audience")
	}
	report(f.bob.token, map[string]bool{"speaking": true, "camera": true}, http.StatusNoContent)
	if hasUpdate(drainUpdates(t, ownerStream), "participant.state", f.study) || !s.outsideReports.empty() {
		t.Fatal("disabled reports were retained or published")
	}
	report(f.alice.token, map[string]bool{"speaking": true}, http.StatusNotFound)
	if _, err := s.disconnectUserFromNest(f.study, f.bob.user.ID, "disconnected", false); err != nil {
		t.Fatal(err)
	}
	nest, err := s.findNest(f.study)
	if err != nil || nest.Outside != all || nest.OutsidePending != nil {
		t.Fatalf("pending settings did not apply on disconnect: %+v, %v", nest, err)
	}
	joinCall(t, s, f.bob.token, f.study)
	drainUpdates(t, ownerStream)
	drainUpdates(t, bobStream)
	postJSON(t, s, f.bob.token, state, map[string]bool{"hand": true}, http.StatusOK)
	if hasUpdate(drainUpdates(t, ownerStream), "participant.state", f.study) || !hasUpdate(drainUpdates(t, bobStream), "participant.state", f.study) {
		t.Fatal("private hand state escaped the call or failed to reach it")
	}
	var before string
	if err := s.db.QueryRow(`SELECT updated_at FROM session_participants WHERE nest_id = ? AND user_id = ? AND left_at IS NULL`, f.study, f.bob.user.ID).Scan(&before); err != nil {
		t.Fatal(err)
	}
	report(f.bob.token, map[string]bool{"speaking": true, "muted": false, "camera": true, "screen": true}, http.StatusNoContent)
	if !hasUpdate(drainUpdates(t, ownerStream), "participant.state", f.study) {
		t.Fatal("visible report did not invalidate the outside view")
	}
	var after string
	if err := s.db.QueryRow(`SELECT updated_at FROM session_participants WHERE nest_id = ? AND user_id = ? AND left_at IS NULL`, f.study, f.bob.user.ID).Scan(&after); err != nil || after != before {
		t.Fatalf("report wrote to participant row: %s -> %s (%v)", before, after, err)
	}
	reported := s.outsideReports.of(f.study)[f.bob.user.ID]
	no := false
	if err := s.applyOutsideReport(f.study, f.bob.user.ID, outsideSignals{Speaking: &no}, reported.spokenAt.Add(999*time.Millisecond)); err != nil {
		t.Fatal(err)
	}
	if hasUpdate(drainUpdates(t, ownerStream), "participant.state", f.study) {
		t.Fatal("speaking toggled twice within one second")
	}
	if err := s.applyOutsideReport(f.study, f.bob.user.ID, outsideSignals{Speaking: &no}, reported.spokenAt.Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	visible := string(getJSON(t, s, f.alice.token, f.at("/session"), http.StatusOK))
	for _, flag := range []string{`"speaking":false`, `"muted":false`, `"camera":true`, `"screen":true`} {
		if !strings.Contains(visible, flag) {
			t.Fatalf("missing report %s: %s", flag, visible)
		}
	}
	export := readExportZip(t, getJSON(t, s, f.bob.token, "/v1/account/export", http.StatusOK))
	calls := chatDecode[struct{ Calls []map[string]json.RawMessage }](t, export["calls.json"])
	if len(calls.Calls) != 2 {
		t.Fatalf("expected two of Bob's calls in export: %s", export["calls.json"])
	}
	for _, call := range calls.Calls {
		for _, key := range []string{"speaking", "muted", "camera", "screen", "participants"} {
			if call[key] != nil {
				t.Fatalf("exported call holds %s", key)
			}
		}
	}
	hidden := patch(f.alice.token, OutsideSettings{Screen: true, Camera: true, Muted: true, Speaking: true})
	if hidden.Outside != (OutsideSettings{Screen: true}) || hidden.OutsidePending != nil {
		t.Fatalf("immediate restriction or name dependency failed: %+v", hidden)
	}
	joinCall(t, s, f.carol.token, f.study)
	drainUpdates(t, ownerStream)
	report(f.carol.token, map[string]bool{"screen": true}, http.StatusNoContent)
	report(f.bob.token, map[string]bool{"screen": false}, http.StatusNoContent)
	if hasUpdate(drainUpdates(t, ownerStream), "participant.state", f.study) {
		t.Fatal("an anonymous screen update left the aggregate unchanged")
	}
	report(f.carol.token, map[string]bool{"screen": false}, http.StatusNoContent)
	if !hasUpdate(drainUpdates(t, ownerStream), "participant.state", f.study) {
		t.Fatal("aggregate screen update was lost")
	}
	leave := postJSON(t, s, f.carol.token, f.at("/session/leave"), nil, http.StatusOK)
	if strings.Contains(string(leave), f.bob.user.ID) || !strings.Contains(string(leave), `"activeParticipantCount":1`) {
		t.Fatalf("leave returned the inside view: %s", leave)
	}
	postJSON(t, s, f.bob.token, f.at("/session/leave"), nil, http.StatusOK)
	if !s.outsideReports.empty() {
		t.Fatal("reports survived the call")
	}
	patch(f.alice.token, OutsideSettings{Names: true})
	for _, person := range []chatPerson{f.alice, f.bob} {
		history := getJSON(t, s, person.token, f.at("/history"), http.StatusOK)
		for _, key := range []string{`"speaking"`, `"muted"`, `"camera"`, `"screen"`} {
			if strings.Contains(string(history), key) {
				t.Fatalf("history contains reported state: %s", history)
			}
		}
		if got := len(chatDecode[NestHistory](t, history).Events); (got > 0) != (person.user.ID == f.bob.user.ID) {
			t.Fatalf("history visibility for %s: %s", person.user.ID, history)
		}
	}
}

// This inventory is intentionally explicit. New response or event builders that
// read an unprojected roster, membership or presence must be audited here and
// added to the wire tests when they expose a new surface.
func TestOutsideViewCallSites(t *testing.T) {
	want := map[string][]string{
		"activeParticipants":    {"activeSessionForNest"},
		"activeSessionForNest":  {"activeSessionSummary", "joinActiveSession", "launcherNestForUser", "leaveActiveSession", "moderateVoice", "startCallVote", "updateParticipantState"},
		"launcherNestForUser":   {"getTree", "launcherNestsForUser"},
		"launcherNestsForUser":  {"home", "listLauncherNests"},
		"replyWithSession":      {"activeSessionSummary", "disconnectFromNest", "finishNestEntry", "joinCallSession", "leaveCallSession", "setCallState"},
		"findTreeMember":        {"addTreeMemberCore", "joinTree", "AddUserToSpace", "setTreeMemberNameCore", "setTreeMemberRoleCore", "transferTreeOwnership"},
		"treeMembers":           {"getTree"},
		"memberSeenBy":          {"addTreeMember", "updateTreeMemberName", "transferTreeOwnership", "treeMembers", "updateTreeMemberRole"},
		"friendsForUser":        {"home", "listFriends", "writeAccountExport"},
		"storedPresenceForUser": {"presenceForUser", "presenceHeartbeat"},
		"presenceForUser":       {"applyPresenceHeartbeat", "home", "upsertPresence"},
		"sessionsForNest":       {"nestHistory"},
		"eventsForNest":         {"nestHistory"},
		"nestDetails":           {"getNest"},
		"nestOccupantIDs":       {"heldEntryOccupants", "listWorkshopShares", "signalNestEntry", "publishCallVote", "publishSessionForViewers", "publishWorkshopEvent", "roomKnockAudience", "setNestOutside"},
		"knocksForUser":         {"home", "listKnocks"},
	}
	got := make(map[string][]string)
	files, err := os.ReadDir(".")
	if err != nil {
		t.Fatal(err)
	}
	for _, file := range files {
		name := file.Name()
		if !strings.HasSuffix(name, ".go") || strings.HasSuffix(name, "_test.go") {
			continue
		}
		source, err := parser.ParseFile(token.NewFileSet(), name, nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		for _, decl := range source.Decls {
			fn, ok := decl.(*ast.FuncDecl)
			if !ok {
				continue
			}
			seen := map[string]bool{}
			ast.Inspect(fn.Body, func(node ast.Node) bool {
				call, ok := node.(*ast.CallExpr)
				if !ok {
					return true
				}
				if selector, ok := call.Fun.(*ast.SelectorExpr); ok {
					name := selector.Sel.Name
					if _, tracked := want[name]; tracked && !seen[name] {
						got[name] = append(got[name], fn.Name.Name)
						seen[name] = true
					}
				}
				return true
			})
		}
	}
	for source, expected := range want {
		slices.Sort(got[source])
		slices.Sort(expected)
		if !slices.Equal(got[source], expected) {
			t.Errorf("%s consumers: got %q, want %q", source, got[source], expected)
		}
	}
}

func TestOutsideViewKnockAndAdmin(t *testing.T) {
	f := newVoiceRooms(t)
	s := f.server
	stubLiveKit(s)
	postJSON(t, s, f.alice.token, f.at("/settings"), map[string]any{"outside": OutsideSettings{}, "door": "knock"}, http.StatusOK)
	joinCall(t, s, f.bob.token, f.study)

	knock := chatDecode[struct{ Knock Knock }](t, postJSON(t, s, f.carol.token, "/v1/knocks", map[string]string{"nestId": f.study}, http.StatusCreated)).Knock
	postJSON(t, s, f.bob.token, "/v1/knocks/"+knock.ID+"/accept", nil, http.StatusOK)
	history := chatDecode[struct{ Knocks []Knock }](t, getJSON(t, s, f.carol.token, "/v1/knocks", http.StatusOK))
	if len(history.Knocks) != 1 || history.Knocks[0].Status != "accepted" || history.Knocks[0].ResolvedByUserID != nil {
		t.Fatalf("knock response disclosed who was inside: %+v", history)
	}

	for _, viewer := range []struct {
		person chatPerson
		count  int
	}{{f.alice, 1}, {chatNewPerson(t, s, "host"), 0}} {
		if _, err := s.db.Exec(`UPDATE users SET role = 'admin' WHERE id = ?`, viewer.person.user.ID); err != nil {
			t.Fatal(err)
		}
		detail := chatDecode[struct{ Rooms []AdminRoom }](t, getJSON(t, s, viewer.person.token, "/v1/admin/spaces/"+f.tree, http.StatusOK))
		found := false
		for _, room := range detail.Rooms {
			if room.ID == f.study {
				found = true
				if room.PeopleInCall != viewer.count {
					t.Fatalf("admin %s saw count %d, want %d", viewer.person.user.Username, room.PeopleInCall, viewer.count)
				}
			}
		}
		if !found {
			t.Fatal("admin room inventory omitted the voice room")
		}
	}
}

func TestOutsideViewHidesVoiceWorkshopPublishers(t *testing.T) {
	f := newVoiceRooms(t)
	s := f.server
	stubLiveKit(s)
	enableWorkshop(s, nil)
	postJSON(t, s, f.alice.token, f.at("/settings"), map[string]any{"outside": OutsideSettings{}}, http.StatusOK)
	joinCall(t, s, f.bob.token, f.study)
	joinCall(t, s, f.carol.token, f.study)
	ownerStream := s.events.subscribe(f.alice.user.ID)
	insideStream := s.events.subscribe(f.carol.user.ID)
	share := createShare(t, s, f.bob.token, nestShare(f.study, nil), http.StatusCreated)
	if got := listShares(t, s, f.alice.token, "nest", f.study); len(got) != 0 {
		t.Fatalf("outside viewer saw the publisher: %+v", got)
	}
	if got := listShares(t, s, f.carol.token, "nest", f.study); len(got) != 1 || got[0].ID != share.ID {
		t.Fatalf("inside viewer did not see the share: %+v", got)
	}
	for _, update := range drainUpdates(t, ownerStream) {
		if update.Share != nil {
			t.Fatal("outside viewer received a Workshop share event")
		}
	}
	found := false
	for _, update := range drainUpdates(t, insideStream) {
		if update.Share != nil && update.Share.ID == share.ID {
			found = true
		}
	}
	if !found {
		t.Fatal("inside viewer did not receive the Workshop share event")
	}
}

func TestOutsideViewStopsVotesAtTheCallBoundary(t *testing.T) {
	room := newVoteRoom(t)
	s := room.server
	path := "/v1/nests/" + room.nestID
	vote := room.start(t, room.alice, room.bobID, http.StatusCreated)
	stream := s.events.subscribe(room.daveID)
	postJSON(t, s, room.dave, path+"/session/leave", nil, http.StatusOK)
	drainUpdates(t, stream)
	if got := decodeVote(t, getJSON(t, s, room.dave, path+"/votes/current", http.StatusOK)); got.ID != "" {
		t.Fatalf("former participant could read the live vote: %+v", got)
	}
	room.ballot(t, room.carol, vote.ID, false, http.StatusOK)
	if hasUpdate(drainUpdates(t, stream), "call.vote", room.nestID) {
		t.Fatal("former participant received a live vote update")
	}
}
