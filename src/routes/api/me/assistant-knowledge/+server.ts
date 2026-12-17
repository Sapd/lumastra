// SPDX-FileCopyrightText: 2026 Denis Arnst (Sapd)
// SPDX-License-Identifier: AGPL-3.0-only

// GET/PATCH/DELETE /api/me/assistant-knowledge: what the assistant knows about the caller (web only).
import { mount } from '$lib/server/api/mount.js';
import { def } from '$lib/server/api/defs/me/assistant-knowledge.js';

export const { GET, PATCH, DELETE } = mount(def, { surface: 'internal' });
