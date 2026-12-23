package http

import (
	"database/sql"
	"errors"
	"regexp"
	"strings"

	"raven/services/api/internal/database"

	"github.com/gofiber/fiber/v2"
)

// builtinScenes are the scenes every Raven client ships with. The server keeps only the id;
// the picture and where its places are live in the client.
var builtinScenes = map[string]bool{"bedroom": true}

// placeIDPattern is the shape of a place id. The server does not know a scene's places, so
// it checks only the form; a client draws anyone on a place it does not know as standing.
var placeIDPattern = regexp.MustCompile(`^[a-z0-9-]{1,40}$`)

var errPlaceTaken = fiber.NewError(fiber.StatusConflict, "Someone just took that seat.")

// normalizeNestScene reads a scene from a request. "" turns the scene off and returns nil.
func normalizeNestScene(raw string) (*string, error) {
	scene := strings.ToLower(strings.TrimSpace(raw))
	if scene == "" {
		return nil, nil
	}
	if !builtinScenes[scene] {
		return nil, fiber.NewError(fiber.StatusBadRequest, "Unknown scene")
	}
	return &scene, nil
}

// normalizePlace reads a place from a request. "" means standing.
func normalizePlace(raw string) (string, error) {
	place := strings.TrimSpace(raw)
	if place != "" && !placeIDPattern.MatchString(place) {
		return "", fiber.NewError(fiber.StatusBadRequest, "Invalid place")
	}
	return place, nil
}

// setNestScene changes the scene a room is drawn as. The places belonged to the old scene,
// so everyone in the call stands up.
func (s *Server) setNestScene(nest Nest, scene *string) (Nest, error) {
	if scene != nil && !nestBelongsToTree(nest) {
		return Nest{}, fiber.NewError(fiber.StatusBadRequest, "Only rooms in a Tree can have a scene")
	}
	// Saving the room with the same scene keeps everyone where they sit.
	if (scene == nil) == (nest.Scene == nil) && (scene == nil || *scene == *nest.Scene) {
		return nest, nil
	}
	now := database.Now()
	tx, err := s.db.Begin()
	if err != nil {
		return Nest{}, err
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`UPDATE nests SET scene = ?, updated_at = ? WHERE id = ? AND status = 'active'`, nullableStringPtr(scene), now, nest.ID); err != nil {
		return Nest{}, err
	}
	var sessionID string
	err = tx.QueryRow(`SELECT id FROM nest_sessions WHERE nest_id = ? AND ended_at IS NULL`, nest.ID).Scan(&sessionID)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return Nest{}, err
	}
	if sessionID != "" {
		if _, err := tx.Exec(`UPDATE session_participants SET place = NULL, updated_at = ? WHERE session_id = ? AND place IS NOT NULL`, now, sessionID); err != nil {
			return Nest{}, err
		}
	}
	if err := tx.Commit(); err != nil {
		return Nest{}, err
	}
	s.broadcastNestUpdate(nest.ID, "nest.changed")
	if sessionID != "" {
		s.broadcastSessionUpdate(nest.ID, sessionID, "participant.state")
	}
	return s.findNest(nest.ID)
}
