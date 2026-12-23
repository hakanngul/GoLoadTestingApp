package store

import (
	"cmp"
	"context"
	"slices"

	"github.com/hakanngul/GoLoadTestingApp/internal/model"
)

var _ AuthProfileStore = (*Memory)(nil)

func (m *Memory) authProfileNameTakenLocked(name, exceptID string) bool {
	for id, p := range m.authProfiles {
		if p.Name == name && id != exceptID {
			return true
		}
	}
	return false
}

// ListAuthProfiles returns every profile, name order.
func (m *Memory) ListAuthProfiles(ctx context.Context) ([]model.AuthProfile, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	out := make([]model.AuthProfile, 0, len(m.authProfiles))
	for _, p := range m.authProfiles {
		out = append(out, normalizeAuthProfile(*p))
	}
	slices.SortFunc(out, func(a, b model.AuthProfile) int {
		return cmp.Or(cmp.Compare(a.Name, b.Name), cmp.Compare(a.ID, b.ID))
	})
	return out, nil
}

// GetAuthProfile returns one profile.
func (m *Memory) GetAuthProfile(ctx context.Context, id string) (model.AuthProfile, error) {
	if err := ctx.Err(); err != nil {
		return model.AuthProfile{}, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	p, ok := m.authProfiles[id]
	if !ok {
		return model.AuthProfile{}, ErrNotFound
	}
	return normalizeAuthProfile(*p), nil
}

// GetAuthProfileByName looks a profile up by its exact name.
func (m *Memory) GetAuthProfileByName(ctx context.Context, name string) (model.AuthProfile, error) {
	if err := ctx.Err(); err != nil {
		return model.AuthProfile{}, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	for _, p := range m.authProfiles {
		if p.Name == name {
			return normalizeAuthProfile(*p), nil
		}
	}
	return model.AuthProfile{}, ErrNotFound
}

// CreateAuthProfile stores a new profile.
func (m *Memory) CreateAuthProfile(ctx context.Context, p model.AuthProfile) (model.AuthProfile, error) {
	if err := ctx.Err(); err != nil {
		return model.AuthProfile{}, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.authProfileNameTakenLocked(p.Name, "") {
		return model.AuthProfile{}, ErrConflict
	}
	st := normalizeAuthProfile(p)
	st.ID = newID()
	st.CreatedAt = now()
	st.UpdatedAt = st.CreatedAt
	m.authProfiles[st.ID] = &st
	return normalizeAuthProfile(st), nil
}

// UpdateAuthProfile replaces everything but ID and CreatedAt.
func (m *Memory) UpdateAuthProfile(ctx context.Context, p model.AuthProfile) (model.AuthProfile, error) {
	if err := ctx.Err(); err != nil {
		return model.AuthProfile{}, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	old, ok := m.authProfiles[p.ID]
	if !ok {
		return model.AuthProfile{}, ErrNotFound
	}
	if m.authProfileNameTakenLocked(p.Name, p.ID) {
		return model.AuthProfile{}, ErrConflict
	}
	st := normalizeAuthProfile(p)
	st.CreatedAt = old.CreatedAt
	st.UpdatedAt = now()
	m.authProfiles[st.ID] = &st
	return normalizeAuthProfile(st), nil
}

// DeleteAuthProfile removes a profile.
func (m *Memory) DeleteAuthProfile(ctx context.Context, id string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, ok := m.authProfiles[id]; !ok {
		return ErrNotFound
	}
	delete(m.authProfiles, id)
	return nil
}
