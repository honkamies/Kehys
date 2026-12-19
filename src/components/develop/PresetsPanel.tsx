import React, { useMemo, useState } from 'react';
import { open, save } from '@tauri-apps/plugin-dialog';
import {
  Download,
  FolderPlus,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  deleteUserPreset,
  exportUserPreset,
  importUserPreset,
  saveUserPreset,
} from '../../api/tauri';
import { BUILTIN_PRESETS } from '../../presets/builtinPresets';
import { useAppStore } from '../../store/appStore';
import type { EditRecipe, UserPreset } from '../../types/edit';
import { Accordion } from '../ui/Accordion';

type PresetGroupKey =
  | 'basic'
  | 'presence'
  | 'curves'
  | 'hsl'
  | 'grading'
  | 'detail'
  | 'effects'
  | 'crop';

const GROUP_OPTIONS: { key: PresetGroupKey; label: string }[] = [
  { key: 'basic', label: 'Basic Tone & Color' },
  { key: 'presence', label: 'Presence (Clarity / Dehaze / Sat)' },
  { key: 'curves', label: 'Tone Curve' },
  { key: 'hsl', label: 'HSL Color Mixer' },
  { key: 'grading', label: '3-Way Color Grading' },
  { key: 'detail', label: 'Detail, Sharpening & Denoise' },
  { key: 'effects', label: 'Effects (B&W / Glow / Vignette / Grain)' },
  { key: 'crop', label: 'Crop & Transform' },
];

const DEFAULT_GROUPS = ['My Presets', 'Landscape', 'Portrait', 'Film', 'B&W', 'Night', 'Color'];

export function buildSelectivePatch(
  recipe: EditRecipe,
  included: Record<PresetGroupKey, boolean>
): Partial<EditRecipe> {
  const patch: Partial<EditRecipe> = {};
  if (included.basic) {
    patch.temperature = recipe.temperature;
    patch.tint = recipe.tint;
    patch.exposure = recipe.exposure;
    patch.contrast = recipe.contrast;
    patch.highlights = recipe.highlights;
    patch.shadows = recipe.shadows;
    patch.whites = recipe.whites;
    patch.blacks = recipe.blacks;
    patch.brilliance = recipe.brilliance;
  }
  if (included.presence) {
    patch.texture = recipe.texture;
    patch.clarity = recipe.clarity;
    patch.dehaze = recipe.dehaze;
    patch.vibrance = recipe.vibrance;
    patch.saturation = recipe.saturation;
  }
  if (included.curves) {
    patch.curves = structuredClone(recipe.curves);
  }
  if (included.hsl) {
    patch.hsl = structuredClone(recipe.hsl);
  }
  if (included.grading) {
    patch.gradingShadows = { ...recipe.gradingShadows };
    patch.gradingMidtones = { ...recipe.gradingMidtones };
    patch.gradingHighlights = { ...recipe.gradingHighlights };
    patch.gradingBlending = recipe.gradingBlending;
    patch.gradingBalance = recipe.gradingBalance;
  }
  if (included.detail) {
    patch.sharpenAmount = recipe.sharpenAmount;
    patch.sharpenRadius = recipe.sharpenRadius;
    patch.sharpenMasking = recipe.sharpenMasking;
    patch.denoiseLuma = recipe.denoiseLuma;
    patch.denoiseColor = recipe.denoiseColor;
    patch.denoiseDetail = recipe.denoiseDetail;
    patch.aiDenoiseEnabled = recipe.aiDenoiseEnabled;
    patch.aiDenoiseModel = recipe.aiDenoiseModel;
    patch.aiDenoiseStrength = recipe.aiDenoiseStrength;
  }
  if (included.effects) {
    patch.bwEnabled = recipe.bwEnabled;
    patch.dynamicContrast = recipe.dynamicContrast;
    patch.glowAmount = recipe.glowAmount;
    patch.glowRadius = recipe.glowRadius;
    patch.vignetteAmount = recipe.vignetteAmount;
    patch.vignetteMidpoint = recipe.vignetteMidpoint;
    patch.vignetteRoundness = recipe.vignetteRoundness;
    patch.vignetteFeather = recipe.vignetteFeather;
    patch.grainAmount = recipe.grainAmount;
    patch.grainSize = recipe.grainSize;
    patch.grainRoughness = recipe.grainRoughness;
  }
  if (included.crop) {
    patch.crop = { ...recipe.crop };
  }
  return patch;
}

export const PresetsPanel: React.FC = () => {
  const {
    recipe,
    userPresets,
    refreshUserPresets,
    applyPresetToSelected,
    setStatusMessage,
  } = useAppStore();

  const [query, setQuery] = useState('');
  const [creating, setCreating] = useState(false);
  const [presetName, setPresetName] = useState('');
  const [presetGroup, setPresetGroup] = useState('My Presets');
  const [included, setIncluded] = useState<Record<PresetGroupKey, boolean>>({
    basic: true,
    presence: true,
    curves: true,
    hsl: true,
    grading: true,
    detail: true,
    effects: true,
    crop: false,
  });

  const existingGroups = useMemo(() => {
    const s = new Set(DEFAULT_GROUPS);
    userPresets.forEach((p) => p.group && s.add(p.group));
    return Array.from(s);
  }, [userPresets]);

  const filteredUser = useMemo(() => {
    const q = query.trim().toLowerCase();
    return userPresets.filter(
      (p) => !q || p.name.toLowerCase().includes(q) || p.group.toLowerCase().includes(q)
    );
  }, [userPresets, query]);

  const groupedUser = useMemo(() => {
    const map = new Map<string, UserPreset[]>();
    for (const p of filteredUser) {
      const g = p.group || 'My Presets';
      if (!map.has(g)) map.set(g, []);
      map.get(g)!.push(p);
    }
    return Array.from(map.entries());
  }, [filteredUser]);

  const filteredBuiltin = useMemo(() => {
    const q = query.trim().toLowerCase();
    return BUILTIN_PRESETS.filter(
      (p) => !q || p.name.toLowerCase().includes(q) || p.category.toLowerCase().includes(q)
    );
  }, [query]);

  const handleSaveNew = async () => {
    const name = presetName.trim();
    if (!name) return;
    const patch = buildSelectivePatch(recipe, included);
    const id = `${name.toLowerCase().replace(/[^a-z0-9]+/g, '_')}_${Date.now().toString(36)}`;
    try {
      await saveUserPreset({
        id,
        name,
        group: presetGroup.trim() || 'My Presets',
        createdAt: '',
        patch,
      });
      await refreshUserPresets();
      setPresetName('');
      setCreating(false);
      setStatusMessage(`Saved preset "${name}" to disk (.kehys-preset.json).`);
    } catch (err) {
      setStatusMessage(`Save preset failed: ${String(err)}`);
    }
  };

  const handleUpdateExisting = async (preset: UserPreset) => {
    const patch = buildSelectivePatch(recipe, included);
    try {
      await saveUserPreset({ ...preset, patch });
      await refreshUserPresets();
      setStatusMessage(`Updated preset "${preset.name}" with current edits.`);
    } catch (err) {
      setStatusMessage(`Update preset failed: ${String(err)}`);
    }
  };

  const handleDelete = async (preset: UserPreset) => {
    try {
      await deleteUserPreset(preset.id);
      await refreshUserPresets();
      setStatusMessage(`Deleted preset "${preset.name}".`);
    } catch (err) {
      setStatusMessage(`Delete preset failed: ${String(err)}`);
    }
  };

  const handleExport = async (preset: UserPreset) => {
    try {
      const dest = await save({
        title: `Export Preset "${preset.name}"`,
        defaultPath: `${preset.name.replace(/[^a-zA-Z0-9_-]+/g, '_')}.kehys-preset.json`,
        filters: [{ name: 'Kehys Preset', extensions: ['json'] }],
      });
      if (dest) {
        await exportUserPreset(preset.id, dest);
        setStatusMessage(`Exported preset to ${dest}`);
      }
    } catch (err) {
      setStatusMessage(`Export preset failed: ${String(err)}`);
    }
  };

  const handleImport = async () => {
    try {
      const selected = await open({
        title: 'Import Kehys Preset (.kehys-preset.json)',
        multiple: true,
        filters: [{ name: 'Kehys Preset', extensions: ['json'] }],
      });
      const files = Array.isArray(selected) ? selected : selected ? [selected] : [];
      if (!files.length) return;
      for (const f of files) {
        await importUserPreset(f);
      }
      await refreshUserPresets();
      setStatusMessage(`Imported ${files.length} preset file(s).`);
    } catch (err) {
      setStatusMessage(`Import preset failed: ${String(err)}`);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column' }}>
      {/* Action Bar: Save New + Import + Search */}
      <div style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 7, borderBottom: '1px solid var(--border-subtle)' }}>
        <div style={{ display: 'flex', gap: 5 }}>
          <button
            className="btn btn-primary"
            style={{ flex: 1, justifyContent: 'center' }}
            onClick={() => setCreating(!creating)}
          >
            <Plus size={12} /> {creating ? 'Close Save Form' : 'Save Current as Preset'}
          </button>
          <button className="btn" onClick={handleImport} title="Import .kehys-preset.json file(s)">
            <Upload size={12} /> Import
          </button>
        </div>

        <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
          <Search size={12} style={{ position: 'absolute', left: 7, color: 'var(--text-3)' }} />
          <input
            className="dark-input"
            style={{ width: '100%', paddingLeft: 24 }}
            placeholder="Search presets…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>

        {/* Save New Preset Drawer (Selective Parameter Checkboxes!) */}
        {creating && (
          <div
            style={{
              background: '#1c1c1c',
              border: '1px solid var(--accent)',
              borderRadius: 6,
              padding: 9,
              display: 'flex',
              flexDirection: 'column',
              gap: 7,
            }}
          >
            <div style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--accent)', textTransform: 'uppercase' }}>
              New Develop Preset (.kehys-preset.json)
            </div>
            <input
              className="dark-input"
              placeholder="Preset name (e.g. Nordic Blue Hour)"
              value={presetName}
              onChange={(e) => setPresetName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && presetName.trim()) handleSaveNew();
              }}
              autoFocus
            />
            <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              <FolderPlus size={12} style={{ color: 'var(--text-3)', flexShrink: 0 }} />
              <input
                className="dark-input"
                list="kehys-preset-groups"
                style={{ flex: 1 }}
                value={presetGroup}
                onChange={(e) => setPresetGroup(e.target.value)}
                placeholder="Group / Category"
              />
              <datalist id="kehys-preset-groups">
                {existingGroups.map((g) => (
                  <option key={g} value={g} />
                ))}
              </datalist>
            </div>

            <div style={{ fontSize: 10, color: 'var(--text-2)', marginTop: 2 }}>
              Include adjustments:
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
              {GROUP_OPTIONS.map((opt) => (
                <label
                  key={opt.key}
                  style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: 'var(--text-1)', cursor: 'pointer' }}
                >
                  <input
                    type="checkbox"
                    checked={included[opt.key]}
                    onChange={(e) => setIncluded({ ...included, [opt.key]: e.target.checked })}
                  />
                  <span>{opt.label}</span>
                </label>
              ))}
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 5, marginTop: 3 }}>
              <button className="btn" onClick={() => setCreating(false)}>
                Cancel
              </button>
              <button className="btn btn-primary" disabled={!presetName.trim()} onClick={handleSaveNew}>
                Save Preset
              </button>
            </div>
          </div>
        )}
      </div>

      {/* User Saved Presets (Grouped) */}
      {groupedUser.length === 0 ? (
        <div style={{ padding: '10px 12px', fontSize: 11, color: 'var(--text-3)', borderBottom: '1px solid var(--border-subtle)' }}>
          No custom presets saved yet. Click <strong>Save Current as Preset</strong> above to save your looks to disk.
        </div>
      ) : (
        groupedUser.map(([group, items]) => (
          <Accordion key={group} title={`${group} (${items.length})`} defaultOpen>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {items.map((p) => (
                <div
                  key={p.id}
                  className="preset-row"
                  onClick={() => applyPresetToSelected(p.patch, p.name, false)}
                  title={`Apply "${p.name}" (${Object.keys(p.patch).length} parameters)`}
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {p.name}
                  </span>
                  <div className="preset-row-actions" onClick={(e) => e.stopPropagation()}>
                    <button
                      className="btn btn-ghost"
                      style={{ padding: 2 }}
                      title="Update preset with current edits"
                      onClick={() => handleUpdateExisting(p)}
                    >
                      <RefreshCw size={11} />
                    </button>
                    <button
                      className="btn btn-ghost"
                      style={{ padding: 2 }}
                      title="Export .kehys-preset.json file"
                      onClick={() => handleExport(p)}
                    >
                      <Download size={11} />
                    </button>
                    <button
                      className="btn btn-ghost"
                      style={{ padding: 2, color: 'var(--danger)' }}
                      title="Delete preset"
                      onClick={() => handleDelete(p)}
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </Accordion>
        ))
      )}

      {/* Built-in Studio Presets */}
      <Accordion title={`Studio Built-in (${filteredBuiltin.length})`} defaultOpen>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          {filteredBuiltin.map((p) => (
            <button
              key={p.id}
              className="btn"
              style={{ justifyContent: 'space-between' }}
              onClick={() => applyPresetToSelected(p.patch, p.name, true)}
            >
              <span>{p.name}</span>
              <span style={{ fontSize: 10, color: 'var(--text-3)' }}>{p.category}</span>
            </button>
          ))}
        </div>
      </Accordion>
    </div>
  );
};
