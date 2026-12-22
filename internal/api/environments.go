package api

import (
	"fmt"
	"net/http"

	"github.com/hakanngul/GoLoadTestingApp/internal/environ"
	"github.com/hakanngul/GoLoadTestingApp/internal/model"
)

// handleGetEnvironments returns the environment configuration (the
// built-in defaults until one is saved).
func (s *server) handleGetEnvironments(w http.ResponseWriter, r *http.Request) {
	ss, err := s.settingsStore()
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	cfg, err := environ.Load(r.Context(), ss)
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, cfg)
}

// handlePutEnvironments replaces the whole configuration (admin scope).
func (s *server) handlePutEnvironments(w http.ResponseWriter, r *http.Request) {
	ss, err := s.settingsStore()
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	var cfg model.EnvironmentConfig
	if err := decodeJSON(w, r, &cfg); err != nil {
		s.writeErr(w, r, err)
		return
	}
	details, err := environ.Save(r.Context(), ss, actorName(r), cfg)
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	if len(details) > 0 {
		s.writeErr(w, r, &httpError{status: http.StatusBadRequest, msg: "invalid environments", details: details})
		return
	}
	saved, err := environ.Load(r.Context(), ss)
	if err != nil {
		s.writeErr(w, r, err)
		return
	}
	enabled := 0
	for _, e := range saved.Environments {
		if e.Enabled {
			enabled++
		}
	}
	s.audit(r, model.AuditEnvironmentsChanged, "environments",
		fmt.Sprintf("%d environments (%d enabled), default %s", len(saved.Environments), enabled, saved.Default))
	writeJSON(w, http.StatusOK, saved)
}
