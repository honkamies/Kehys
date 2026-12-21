import React, { useMemo, useState } from 'react';
import { open, save } from '@tauri-apps/plugin-dialog';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Download,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  createPresetFolder,
  deletePresetFolder,
  deleteUserPreset,
  exportUserPreset,
  importLightroomPresetFolder,
  importUserPreset,
  movePresetToFolder,
  renamePresetFolder,
  saveUserPreset,
} from '../../api/tauri';
import { BUILTIN_PRESETS, type PresetDefinition } from '../../presets/builtinPresets';
import { useAppStore } from '../../store/appStore';
import type { EditRecipe, UserPreset } from '../../types/edit';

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
    presetFolders,
    hoverPresetPreview,
    refreshUserPresets,
    applyPresetToSelected,
    setHoverPresetPreview,
    setStatusMessage,
  } = useAppStore();

  const [query, setQuery] = useState('');
  const [creating, setCreating] = useState(false);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [renamingFolder, setRenamingFolder] = useState<string | null>(null);
  const [renameFolderValue, setRenameFolderValue] = useState('');
  const [movingPresetId, setMovingPresetId] = useState<string | null>(null);
  const [dragOverFolder, setDragOverFolder] = useState<string | null>(null);
  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({});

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

  const allUserFolders = useMemo(() => {
    const set = new Set<string>(presetFolders.length ? presetFolders : ['My Presets']);
    userPresets.forEach((p) => {
      if (p.group?.trim()) set.add(p.group.trim());
    });
    return Array.from(set).sort((a, b) => {
      if (a === 'My Presets') return -1;
      if (b === 'My Presets') return 1;
      return a.toLowerCase().localeCompare(b.toLowerCase());
    });
  }, [presetFolders, userPresets]);

  const userFolderBuckets = useMemo(() => {
    const q = query.trim().toLowerCase();
    return allUserFolders
      .map((folder) => {
        const items = userPresets.filter(
          (p) =>
            (p.group || 'My Presets').toLowerCase() === folder.toLowerCase() &&
            (!q ||
              p.name.toLowerCase().includes(q) ||
              folder.toLowerCase().includes(q))
        );
        return { folder, items };
      })
      .filter(({ folder, items }) => !q || items.length > 0 || folder.toLowerCase().includes(q));
  }, [allUserFolders, userPresets, query]);

  const builtinFolderBuckets = useMemo(() => {
    const q = query.trim().toLowerCase();
    const map = new Map<string, PresetDefinition[]>();
    for (const p of BUILTIN_PRESETS) {
      if (q && !p.name.toLowerCase().includes(q) && !p.category.toLowerCase().includes(q)) {
        continue;
      }
      if (!map.has(p.category)) map.set(p.category, []);
      map.get(p.category)!.push(p);
    }
    return Array.from(map.entries());
  }, [query]);

  const toggleFolder = (key: string) => {
    setExpandedFolders((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleCreateFolder = async () => {
    const name = newFolderName.trim();
    if (!name) return;
    try {
      await createPresetFolder(name);
      await refreshUserPresets();
      setPresetGroup(name);
      setNewFolderName('');
      setCreatingFolder(false);
      setStatusMessage(`Created preset folder "${name}".`);
    } catch (err) {
      setStatusMessage(`Create folder failed: ${String(err)}`);
    }
  };

  const handleCommitRenameFolder = async (oldName: string) => {
    const next = renameFolderValue.trim();
    if (!next || next === oldName) {
      setRenamingFolder(null);
      return;
    }
    try {
      await renamePresetFolder(oldName, next);
      await refreshUserPresets();
      setRenamingFolder(null);
      setStatusMessage(`Renamed preset folder "${oldName}" to "${next}".`);
    } catch (err) {
      setStatusMessage(`Rename folder failed: ${String(err)}`);
    }
  };

  const handleDeleteFolder = async (folder: string) => {
    try {
      await deletePresetFolder(folder);
      await refreshUserPresets();
      setStatusMessage(`Deleted folder "${folder}" (presets moved to My Presets).`);
    } catch (err) {
      setStatusMessage(`Delete folder failed: ${String(err)}`);
    }
  };

  const handleMovePreset = async (presetId: string, targetFolder: string) => {
    try {
      await movePresetToFolder(presetId, targetFolder);
      await refreshUserPresets();
      setMovingPresetId(null);
      setStatusMessage(`Moved preset into folder "${targetFolder}".`);
    } catch (err) {
      setStatusMessage(`Move preset failed: ${String(err)}`);
    }
  };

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
      setStatusMessage(`Saved preset "${name}" in "${presetGroup.trim() || 'My Presets'}".`);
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
      setHoverPresetPreview(null);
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
        title: 'Import Kehys or Lightroom Preset (.json, .xmp, .lrtemplate)',
        multiple: true,
        filters: [{ name: 'Presets', extensions: ['json', 'xmp', 'lrtemplate'] }],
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

  const handleImportLrFolder = async () => {
    try {
      const dir = await open({
        directory: true,
        multiple: false,
        title: 'Import Lightroom Preset Pack Folder (.xmp / .lrtemplate)',
      });
      if (typeof dir !== 'string') return;
      const [imported, skipped] = await importLightroomPresetFolder(dir);
      await refreshUserPresets();
      setStatusMessage(`Imported ${imported} Lightroom preset(s)${skipped ? ` (${skipped} skipped)` : ''}.`);
    } catch (err) {
      setStatusMessage(`Lightroom folder import failed: ${String(err)}`);
    }
  };

  return (
    <div
      style={{ display: 'flex', flexDirection: 'column' }}
      onMouseLeave={() => setHoverPresetPreview(null)}
    >
      {/* Action Bar: Save Preset + New Folder + Import + Search */}
      <div
        style={{
          padding: 8,
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
          borderBottom: '1px solid var(--border-subtle)',
        }}
      >
        <div style={{ display: 'flex', gap: 4 }}>
          <button
            className="btn btn-primary"
            style={{ flex: 1, justifyContent: 'center', padding: '4px 7px', fontSize: 10.5 }}
            onClick={() => {
              setCreating(!creating);
              setCreatingFolder(false);
            }}
            title="Save current edits as a reusable preset"
          >
            <Plus size={12} /> {creating ? 'Close' : 'Save Preset'}
          </button>
          <button
            className={`btn ${creatingFolder ? 'btn-active' : ''}`}
            style={{ padding: '4px 7px', fontSize: 10.5 }}
            onClick={() => {
              setCreatingFolder(!creatingFolder);
              setCreating(false);
            }}
            title="Create a new preset folder"
          >
            <FolderPlus size={12} />
          </button>
          <button
            className="btn"
            style={{ padding: '4px 7px', fontSize: 10.5 }}
            onClick={handleImport}
            title="Import Kehys (.json) or Lightroom (.xmp / .lrtemplate) preset file(s)"
          >
            <Upload size={12} />
          </button>
          <button
            className="btn"
            style={{ padding: '4px 7px', fontSize: 10.5 }}
            onClick={handleImportLrFolder}
            title="Batch-import an entire Lightroom preset pack folder (.xmp / .lrtemplate)"
          >
            <FolderInput size={12} />
          </button>
        </div>

        <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
          <Search size={11} style={{ position: 'absolute', left: 7, color: 'var(--text-3)' }} />
          <input
            className="dark-input"
            style={{ width: '100%', paddingLeft: 23, fontSize: 11 }}
            placeholder="Search presets & folders…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>

        {/* Inline New Folder Creator */}
        {creatingFolder && (
          <div
            style={{
              background: '#1c1c1c',
              border: '1px solid var(--accent)',
              borderRadius: 5,
              padding: 7,
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}
          >
            <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--accent)', textTransform: 'uppercase' }}>
              New Preset Folder
            </div>
            <div style={{ display: 'flex', gap: 4 }}>
              <input
                className="dark-input"
                style={{ flex: 1, fontSize: 11 }}
                placeholder="e.g. Weddings, Film, Winter…"
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && newFolderName.trim()) handleCreateFolder();
                  if (e.key === 'Escape') setCreatingFolder(false);
                }}
                autoFocus
              />
              <button
                className="btn btn-primary"
                style={{ padding: '3px 8px' }}
                disabled={!newFolderName.trim()}
                onClick={handleCreateFolder}
              >
                Add
              </button>
            </div>
          </div>
        )}

        {/* Save New Preset Drawer */}
        {creating && (
          <div
            style={{
              background: '#1c1c1c',
              border: '1px solid var(--accent)',
              borderRadius: 6,
              padding: 8,
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}
          >
            <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--accent)', textTransform: 'uppercase' }}>
              Save Develop Preset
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
              <Folder size={12} style={{ color: 'var(--text-3)', flexShrink: 0 }} />
              <select
                className="dark-select"
                style={{ flex: 1 }}
                value={allUserFolders.includes(presetGroup) ? presetGroup : '__custom__'}
                onChange={(e) => {
                  if (e.target.value !== '__custom__') setPresetGroup(e.target.value);
                }}
              >
                {allUserFolders.map((g) => (
                  <option key={g} value={g}>
                    {g}
                  </option>
                ))}
              </select>
            </div>

            <div style={{ fontSize: 10, color: 'var(--text-2)', marginTop: 2 }}>
              Include adjustments:
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
              {GROUP_OPTIONS.map((opt) => (
                <label
                  key={opt.key}
                  style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 10.5, color: 'var(--text-1)', cursor: 'pointer' }}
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
                Save
              </button>
            </div>
          </div>
        )}
      </div>

      {/* USER PRESET FOLDERS */}
      <div className="preset-section-label">
        <span>My Folders</span>
        <span style={{ fontSize: 9.5, color: 'var(--text-3)', fontWeight: 400 }}>
          Drag presets onto folders
        </span>
      </div>

      {userFolderBuckets.map(({ folder, items }) => {
        const key = `user:${folder}`;
        const isOpen = !!expandedFolders[key] || !!query.trim();
        const isDefault = folder === 'My Presets';
        const isRenaming = renamingFolder === folder;
        const isDropTarget = dragOverFolder === folder;

        return (
          <div
            key={key}
            className={`preset-folder-block ${isDropTarget ? 'drop-target' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              if (dragOverFolder !== folder) setDragOverFolder(folder);
            }}
            onDragLeave={() => {
              if (dragOverFolder === folder) setDragOverFolder(null);
            }}
            onDrop={(e) => {
              e.preventDefault();
              setDragOverFolder(null);
              const presetId = e.dataTransfer.getData('text/kehys-preset-id');
              if (presetId) {
                handleMovePreset(presetId, folder);
              }
            }}
          >
            <div className="preset-folder-head" onClick={() => !isRenaming && toggleFolder(key)}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0, flex: 1 }}>
                {isOpen ? (
                  <ChevronDown size={12} style={{ color: 'var(--text-3)', flexShrink: 0 }} />
                ) : (
                  <ChevronRight size={12} style={{ color: 'var(--text-3)', flexShrink: 0 }} />
                )}
                {isOpen ? (
                  <FolderOpen size={12} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                ) : (
                  <Folder size={12} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                )}
                {isRenaming ? (
                  <input
                    className="dark-input"
                    style={{ flex: 1, padding: '1px 5px', fontSize: 11 }}
                    value={renameFolderValue}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => setRenameFolderValue(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleCommitRenameFolder(folder);
                      if (e.key === 'Escape') setRenamingFolder(null);
                    }}
                    autoFocus
                  />
                ) : (
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {folder}
                  </span>
                )}
              </div>

              <div className="preset-folder-actions" onClick={(e) => e.stopPropagation()}>
                {isRenaming ? (
                  <>
                    <button
                      className="btn btn-ghost"
                      style={{ padding: 2, color: 'var(--ok)' }}
                      onClick={() => handleCommitRenameFolder(folder)}
                      title="Save folder name"
                    >
                      <Check size={11} />
                    </button>
                    <button
                      className="btn btn-ghost"
                      style={{ padding: 2 }}
                      onClick={() => setRenamingFolder(null)}
                      title="Cancel"
                    >
                      <X size={11} />
                    </button>
                  </>
                ) : (
                  <>
                    {!isDefault && (
                      <>
                        <button
                          className="btn btn-ghost preset-folder-hover-btn"
                          style={{ padding: 2 }}
                          title="Rename folder"
                          onClick={() => {
                            setRenamingFolder(folder);
                            setRenameFolderValue(folder);
                          }}
                        >
                          <Pencil size={10} />
                        </button>
                        <button
                          className="btn btn-ghost preset-folder-hover-btn"
                          style={{ padding: 2, color: 'var(--danger)' }}
                          title="Delete folder (presets safely moved to My Presets)"
                          onClick={() => handleDeleteFolder(folder)}
                        >
                          <Trash2 size={10} />
                        </button>
                      </>
                    )}
                    <span className="preset-folder-count">{items.length}</span>
                  </>
                )}
              </div>
            </div>

            {isOpen && (
              <div
                className="preset-folder-list"
                onMouseLeave={() => setHoverPresetPreview(null)}
              >
                {items.length === 0 ? (
                  <div style={{ fontSize: 10, color: 'var(--text-3)', padding: '3px 6px 5px 18px', fontStyle: 'italic' }}>
                    Empty folder — save or drag a preset here
                  </div>
                ) : (
                  items.map((p) => {
                    const isPreviewing = hoverPresetPreview?.name === p.name;
                    const isMoving = movingPresetId === p.id;
                    return (
                      <div key={p.id} style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                        <div
                          className={`preset-row ${isPreviewing ? 'previewing' : ''}`}
                          draggable
                          onDragStart={(e) => {
                            e.dataTransfer.setData('text/kehys-preset-id', p.id);
                            e.dataTransfer.effectAllowed = 'move';
                          }}
                          onMouseEnter={() =>
                            setHoverPresetPreview({
                              name: p.name,
                              patch: p.patch,
                              resetBeforeApply: false,
                            })
                          }
                          onClick={() => applyPresetToSelected(p.patch, p.name, false)}
                          title={`Hover to preview • Click to apply "${p.name}"`}
                        >
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {p.name}
                          </span>
                          <div className="preset-row-actions" onClick={(e) => e.stopPropagation()}>
                            <button
                              className="btn btn-ghost"
                              style={{ padding: 2 }}
                              title="Move to another folder"
                              onClick={() => setMovingPresetId(isMoving ? null : p.id)}
                            >
                              <FolderInput size={10.5} />
                            </button>
                            <button
                              className="btn btn-ghost"
                              style={{ padding: 2 }}
                              title="Update preset with current edits"
                              onClick={() => handleUpdateExisting(p)}
                            >
                              <RefreshCw size={10.5} />
                            </button>
                            <button
                              className="btn btn-ghost"
                              style={{ padding: 2 }}
                              title="Export .kehys-preset.json file"
                              onClick={() => handleExport(p)}
                            >
                              <Download size={10.5} />
                            </button>
                            <button
                              className="btn btn-ghost"
                              style={{ padding: 2, color: 'var(--danger)' }}
                              title="Delete preset"
                              onClick={() => handleDelete(p)}
                            >
                              <Trash2 size={10.5} />
                            </button>
                          </div>
                        </div>

                        {isMoving && (
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 4,
                              padding: '3px 6px',
                              background: '#171717',
                              border: '1px solid var(--border)',
                              borderRadius: 4,
                            }}
                          >
                            <span style={{ fontSize: 10, color: 'var(--text-3)' }}>Move to:</span>
                            <select
                              className="dark-select"
                              style={{ flex: 1, fontSize: 10.5, padding: '2px 4px' }}
                              value={p.group || 'My Presets'}
                              onChange={(e) => handleMovePreset(p.id, e.target.value)}
                            >
                              {allUserFolders.map((f) => (
                                <option key={f} value={f}>
                                  {f}
                                </option>
                              ))}
                            </select>
                            <button
                              className="btn btn-ghost"
                              style={{ padding: 2 }}
                              onClick={() => setMovingPresetId(null)}
                            >
                              <X size={10} />
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            )}
          </div>
        );
      })}

      {/* BUILT-IN STUDIO PRESETS (Organized by Category Folders) */}
      <div className="preset-section-label" style={{ marginTop: 4 }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <Sparkles size={10} style={{ color: 'var(--accent)' }} /> Studio Presets
        </span>
        <span className="preset-folder-count">{BUILTIN_PRESETS.length}</span>
      </div>

      {builtinFolderBuckets.map(([category, items]) => {
        const key = `builtin:${category}`;
        const isOpen = !!expandedFolders[key] || !!query.trim();
        return (
          <div key={key} className="preset-folder-block">
            <div className="preset-folder-head" onClick={() => toggleFolder(key)}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0, flex: 1 }}>
                {isOpen ? (
                  <ChevronDown size={12} style={{ color: 'var(--text-3)', flexShrink: 0 }} />
                ) : (
                  <ChevronRight size={12} style={{ color: 'var(--text-3)', flexShrink: 0 }} />
                )}
                {isOpen ? (
                  <FolderOpen size={12} style={{ color: 'var(--text-2)', flexShrink: 0 }} />
                ) : (
                  <Folder size={12} style={{ color: 'var(--text-2)', flexShrink: 0 }} />
                )}
                <span>{category}</span>
              </div>
              <span className="preset-folder-count">{items.length}</span>
            </div>

            {isOpen && (
              <div
                className="preset-folder-list"
                onMouseLeave={() => setHoverPresetPreview(null)}
              >
                {items.map((p) => {
                  const isPreviewing = hoverPresetPreview?.name === p.name;
                  return (
                    <div
                      key={p.id}
                      className={`preset-row ${isPreviewing ? 'previewing' : ''}`}
                      onMouseEnter={() =>
                        setHoverPresetPreview({
                          name: p.name,
                          patch: p.patch,
                          resetBeforeApply: true,
                        })
                      }
                      onClick={() => applyPresetToSelected(p.patch, p.name, true)}
                      title={`Hover to preview • Click to apply "${p.name}"`}
                    >
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {p.name}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};
