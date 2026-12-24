package http

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"raven/services/api/internal/auth"
	"raven/services/api/internal/database"

	livekitauth "github.com/livekit/protocol/auth"
	"github.com/livekit/protocol/livekit"
)

func heldTestParticipants(t *testing.T, f doorFixture, token, userID string) []*livekit.ParticipantInfo {
	t.Helper()
	var participants []*livekit.ParticipantInfo
	for _, suffix := range []string{"", "audio", "video"} {
		path := f.path("/livekit-token?held=1")
		if suffix != "" {
			path += "&identity=" + suffix
		}
		var payload struct{ Token, Identity string }
		if err := json.Unmarshal(postJSON(t, f.server, token, path, nil, http.StatusOK), &payload); err != nil {
			t.Fatal(err)
		}
		verifier, err := livekitauth.ParseAPIToken(payload.Token)
		if err != nil {
			t.Fatal(err)
		}
		identity, claims, err := verifier.Verify(f.server.liveKitAPISecret)
		if err != nil {
			t.Fatal(err)
		}
		wantIdentity := userID
		if suffix != "" {
			wantIdentity += "#" + suffix
		}
		permission := claims.Video.ToPermission()
		if identity.Subject != wantIdentity || payload.Identity != wantIdentity || !permission.Hidden ||
			permission.CanPublish || permission.CanSubscribe || permission.CanPublishData || permission.CanUpdateMetadata {
			t.Fatalf("unexpected held grant for %q: %v", identity.Subject, permission)
		}
		hold := f.server.activeEntryHold(f.nest, userID, time.Now())
		if hold == nil || claims.Attributes[auth.LiveKitHoldAttribute] != hold.id {
			t.Fatal("token did not identify the live hold")
		}
		participants = append(participants, &livekit.ParticipantInfo{
			Sid: "PA_" + payload.Identity, Identity: payload.Identity, State: livekit.ParticipantInfo_ACTIVE,
			Permission: permission, Attributes: claims.Attributes,
		})
	}
	return participants
}

func TestHeldEntryRequiresConnectedRolesNoticeAndDelay(t *testing.T) {
	f := newDoorFixture(t)
	ownerID := testUserID(t, f.server, "alice")
	postJSON(t, f.server, f.alice, f.path("/join"), nil, http.StatusOK)
	held := heldTestParticipants(t, f, f.alice, ownerID)
	bob := f.server.events.subscribe(f.bobID)
	f.server.listLiveKitParticipants = func(context.Context, string) ([]*livekit.ParticipantInfo, error) {
		return held[:2], nil
	}
	postJSON(t, f.server, f.alice, f.path("/entry-notice?held=1"), nil, http.StatusConflict)
	expectNoUpdate(t, bob, "occupant after incomplete connect")
	postJSON(t, f.server, f.alice, f.path("/session/join"), nil, http.StatusConflict)
	postJSON(t, f.server, f.alice, f.path("/presence/join"), nil, http.StatusConflict)

	f.server.listLiveKitParticipants = func(context.Context, string) ([]*livekit.ParticipantInfo, error) {
		return held, nil
	}
	postJSON(t, f.server, f.alice, f.path("/enter"), nil, http.StatusConflict)
	postJSON(t, f.server, f.alice, f.path("/entry-notice?held=1"), nil, http.StatusOK)
	if update := receiveUpdate(t, bob); update.Type != "nest.entering" || update.ActorID != ownerID {
		t.Fatalf("unexpected announcement: %+v", update)
	}
	postJSON(t, f.server, f.alice, f.path("/enter"), nil, http.StatusConflict)
	matureEntryNotice(f.server, f.nest, ownerID)

	var opened int
	f.server.updateLiveKitEntry = func(_ context.Context, req *livekit.UpdateParticipantRequest) (*livekit.ParticipantInfo, error) {
		opened++
		if req.Permission.Hidden || !req.Permission.CanPublish || !req.Permission.CanSubscribe {
			t.Fatalf("unexpected open permission: %+v", req.Permission)
		}
		return &livekit.ParticipantInfo{Sid: "PA_" + req.Identity, Permission: req.Permission}, nil
	}
	postJSON(t, f.server, f.alice, f.path("/enter"), nil, http.StatusNoContent)
	if opened != 3 || f.server.activeEntryHold(f.nest, ownerID, time.Now()) != nil {
		t.Fatalf("opening called LiveKit %d times or retained the hold", opened)
	}
	deleteJSON(t, f.server, f.alice, f.path("/entry-notice?held=1"), http.StatusNoContent)
	if update := receiveUpdate(t, bob); update.Type != "nest.entering.cancelled" || update.ActorID != ownerID {
		t.Fatalf("unexpected withdrawal: %+v", update)
	}
	postJSON(t, f.server, f.alice, f.path("/session/join"), nil, http.StatusOK)
}

func matureEntryNotice(s *Server, nestID, userID string) {
	hold := s.activeEntryHold(nestID, userID, time.Now())
	hold.announcedAt = time.Now().Add(-nestEntryDelaySeconds * time.Second)
}

func TestHeldEntryExpiryAndReconcileAfterRestart(t *testing.T) {
	f := newDoorFixture(t)
	ownerID := testUserID(t, f.server, "alice")
	postJSON(t, f.server, f.alice, f.path("/join"), nil, http.StatusOK)
	held := heldTestParticipants(t, f, f.alice, ownerID)
	room := liveKitSessionName(f.nest)
	permissions := recordPermissions(f.server)
	var removed []string
	f.server.removeParticipant = func(_, identity string) { removed = append(removed, identity) }
	f.server.reconcileLiveKitRoom(room, f.nest, held)
	if len(removed) != 0 || permissions.forIdentity(room, ownerID+"#audio") != nil {
		t.Fatal("reconcile interfered with a live hold")
	}
	hold := f.server.activeEntryHold(f.nest, ownerID, time.Now())
	if f.server.activeEntryHold(f.nest, ownerID, hold.expiresAt) != nil {
		t.Fatal("hold did not expire")
	}
	f.server.expireEntryHolds(hold.expiresAt)
	postJSON(t, f.server, f.alice, f.path("/enter"), nil, http.StatusConflict)
	f.server.reconcileLiveKitRoom(room, f.nest, held)
	if len(removed) != 3 || permissions.forIdentity(room, ownerID+"#audio") != nil {
		t.Fatalf("orphaned hidden roles were not removed: %v", removed)
	}
}

func TestModerationWhileHeldIsAppliedOnlyAtOpen(t *testing.T) {
	f := newDoorFixture(t)
	postJSON(t, f.server, f.alice, f.path("/settings"), map[string]string{"door": "open"}, http.StatusOK)
	postJSON(t, f.server, f.carol, f.path("/join"), nil, http.StatusOK)
	held := heldTestParticipants(t, f, f.carol, f.carolID)
	room := liveKitSessionName(f.nest)
	recorder := recordPermissions(f.server)
	f.server.listLiveKitParticipants = func(context.Context, string) ([]*livekit.ParticipantInfo, error) {
		return held, nil
	}
	postJSON(t, f.server, f.carol, f.path("/entry-notice?held=1"), nil, http.StatusOK)
	matureEntryNotice(f.server, f.nest, f.carolID)
	postJSON(t, f.server, f.alice, voicePath(f.nest, f.carolID), map[string]bool{"muted": true}, http.StatusOK)
	if recorder.forIdentity(room, f.carolID+"#audio") != nil {
		t.Fatal("moderation changed a held participant's live permission")
	}

	var audioPermission *livekit.ParticipantPermission
	f.server.updateLiveKitEntry = func(_ context.Context, req *livekit.UpdateParticipantRequest) (*livekit.ParticipantInfo, error) {
		if req.Identity == f.carolID+"#audio" {
			audioPermission = req.Permission
		}
		return &livekit.ParticipantInfo{Sid: "PA_" + req.Identity, Permission: req.Permission}, nil
	}
	postJSON(t, f.server, f.carol, f.path("/enter"), nil, http.StatusNoContent)
	if audioPermission == nil || audioPermission.Hidden || audioPermission.CanPublish || !audioPermission.CanSubscribe {
		t.Fatalf("open did not preserve a moderator's mute: %+v", audioPermission)
	}
}

func TestHeldEntryChecksTheDoorAgainAtOpen(t *testing.T) {
	f := newDoorFixture(t)
	postJSON(t, f.server, f.carol, f.path("/livekit-token?held=1"), nil, http.StatusForbidden)
	postJSON(t, f.server, f.alice, f.path("/settings"), map[string]string{"door": "open"}, http.StatusOK)
	postJSON(t, f.server, f.carol, f.path("/join"), nil, http.StatusOK)
	held := heldTestParticipants(t, f, f.carol, f.carolID)
	f.server.listLiveKitParticipants = func(context.Context, string) ([]*livekit.ParticipantInfo, error) {
		return held, nil
	}
	postJSON(t, f.server, f.carol, f.path("/entry-notice?held=1"), nil, http.StatusOK)
	matureEntryNotice(f.server, f.nest, f.carolID)
	postJSON(t, f.server, f.alice, f.path("/settings"), map[string]string{"door": "knock"}, http.StatusOK)
	f.server.updateLiveKitEntry = func(context.Context, *livekit.UpdateParticipantRequest) (*livekit.ParticipantInfo, error) {
		t.Fatal("refused entry attempted to lift a hold")
		return nil, nil
	}
	assertKnockRequired(t, postJSON(t, f.server, f.carol, f.path("/enter"), nil, http.StatusForbidden))
}

func TestRemovedMemberCannotOpenHeldEntry(t *testing.T) {
	f := newDoorFixture(t)
	postJSON(t, f.server, f.alice, f.path("/settings"), map[string]string{"door": "open"}, http.StatusOK)
	postJSON(t, f.server, f.carol, f.path("/join"), nil, http.StatusOK)
	held := heldTestParticipants(t, f, f.carol, f.carolID)
	f.server.listLiveKitParticipants = func(context.Context, string) ([]*livekit.ParticipantInfo, error) {
		return held, nil
	}
	postJSON(t, f.server, f.carol, f.path("/entry-notice?held=1"), nil, http.StatusOK)
	matureEntryNotice(f.server, f.nest, f.carolID)
	if _, err := f.server.db.Exec(
		"UPDATE nest_members SET removed_until = ? WHERE nest_id = ? AND user_id = ?",
		database.Timestamp(time.Now().Add(time.Minute)), f.nest, f.carolID,
	); err != nil {
		t.Fatal(err)
	}
	f.server.updateLiveKitEntry = func(context.Context, *livekit.UpdateParticipantRequest) (*livekit.ParticipantInfo, error) {
		t.Fatal("removal allowed a held participant to open")
		return nil, nil
	}
	postJSON(t, f.server, f.carol, f.path("/enter"), nil, http.StatusForbidden)
	postJSON(t, f.server, f.carol, f.path("/livekit-token?held=1"), nil, http.StatusForbidden)
}
