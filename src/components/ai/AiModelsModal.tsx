import React, { useEffect, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import {
  AlertCircle,
  CheckCircle2,
  Cpu,
  Download,
  FileText,
  FolderOpen,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import {
  cancelAiModelDownload,
  checkAiModelUpdates,
  deleteAiModel,
  downloadAiModel,
  getModelsDir,
  getSystemCapabilities,
  isTauriEnv,
  openLogsFolder,
  readRecentLogs,
  setAiBackend,
} from '../../api/tauri';
import { useAppStore } from '../../store/appStore';

interface DownloadProgress {
  modelId: string;
  fileName: string;
  fileIndex: number;
  fileCount: number;
  downloadedBytes: number;
  totalBytes: number;
  speedMbps: number;
  percent: number;
  status: string;
  error?: string;
}

function fmtMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const AiModelsModal: React.FC = () => {
  const { aiModelsModalOpen, setAiModelsModalOpen, aiModels, refreshAiModels, setStatusMessage } =
    useAppStore();
  const [caps, setCaps] = useState<Record<string, string>>({});
  const [modelsDir, setModelsDir] = useState('');
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [prog, setProg] = useState<DownloadProgress | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [updateFlags, setUpdateFlags] = useState<Record<string, boolean>>({});
  const [updateCheckInfo, setUpdateCheckInfo] = useState<string | null>(null);
  const [showLogs, setShowLogs] = useState(false);
  const [logText, setLogText] = useState('');

  useEffect(() => {
    if (!aiModelsModalOpen) return;
    setErrorMsg(null);
    refreshAiModels();
    getSystemCapabilities().then(setCaps).catch(() => {});
    getModelsDir().then(setModelsDir).catch(() => {});

    let unlisten: (() => void) | null = null;
    if (isTauriEnv()) {
      listen<DownloadProgress>('ai-model-download', (ev) => {
        setProg(ev.payload);
        if (ev.payload.status === 'error') {
          setErrorMsg(ev.payload.error || 'Download failed.');
          setDownloadingId(null);
        } else if (ev.payload.status === 'done' || ev.payload.status === 'cancelled') {
          setDownloadingId(null);
          refreshAiModels();
        }
      })
        .then((fn) => {
          unlisten = fn;
        })
        .catch(() => {});
    }
    return () => {
      unlisten?.();
    };
  }, [aiModelsModalOpen, refreshAiModels]);

  if (!aiModelsModalOpen) return null;

  const handleDownload = async (id: string) => {
    setErrorMsg(null);
    setDownloadingId(id);
    setProg({
      modelId: id,
      fileName: 'Connecting to Hugging Face…',
      fileIndex: 1,
      fileCount: 1,
      downloadedBytes: 0,
      totalBytes: 0,
      speedMbps: 0,
      percent: 0,
      status: 'downloading',
    });
    try {
      await downloadAiModel(id);
      setUpdateFlags((u) => ({ ...u, [id]: false }));
      await refreshAiModels();
      setStatusMessage(`Installed AI model: ${id}`);
    } catch (err) {
      const msg = String(err);
      if (!msg.toLowerCase().includes('cancelled')) {
        setErrorMsg(msg);
      }
      setStatusMessage(`Model download: ${msg}`);
    } finally {
      setDownloadingId(null);
    }
  };

  const handleCheckUpdates = async () => {
    setCheckingUpdates(true);
    setErrorMsg(null);
    setUpdateCheckInfo(null);
    try {
      const res = await checkAiModelUpdates();
      setUpdateFlags(res);
      const count = Object.values(res).filter(Boolean).length;
      setUpdateCheckInfo(
        count > 0
          ? `${count} model update${count === 1 ? '' : 's'} available on Hugging Face.`
          : 'All installed models are up to date.'
      );
    } catch (err) {
      setErrorMsg(`Update check failed: ${String(err)}`);
    } finally {
      setCheckingUpdates(false);
    }
  };

  const handleDelete = async (id: string) => {
    setErrorMsg(null);
    await deleteAiModel(id);
    setUpdateFlags((u) => ({ ...u, [id]: false }));
    await refreshAiModels();
    setStatusMessage(`Removed local AI model: ${id}`);
  };

  const handleBackendChange = async (mode: 'auto' | 'cpu') => {
    try {
      await setAiBackend(mode);
      const nextCaps = await getSystemCapabilities();
      setCaps(nextCaps);
      setStatusMessage(
        mode === 'cpu'
          ? 'AI Accelerator switched to CPU Safe Mode.'
          : 'AI Accelerator switched to Auto (GPU + CPU Fallback).'
      );
    } catch (err) {
      setErrorMsg(`Failed changing AI backend: ${String(err)}`);
    }
  };

  const handleToggleLogs = async () => {
    const next = !showLogs;
    setShowLogs(next);
    if (next) {
      try {
        const text = await readRecentLogs(120);
        setLogText(text);
      } catch (err) {
        setLogText(`Unable to read logs: ${String(err)}`);
      }
    }
  };

  const anyInstalled = aiModels.some((m) => m.installed);
  const currentBackend = caps.aiBackend === 'cpu' ? 'cpu' : 'auto';

  return (
    <div className="modal-backdrop" onClick={() => !downloadingId && setAiModelsModalOpen(false)}>
      <div className="modal-card" style={{ width: 720 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Cpu size={15} style={{ color: 'var(--accent)' }} />
            <span>Free Local AI Models (ONNX — No Account Needed)</span>
          </div>
          <button
            className="btn btn-ghost btn-icon"
            disabled={!!downloadingId}
            onClick={() => setAiModelsModalOpen(false)}
          >
            <X size={15} />
          </button>
        </div>

        <div className="modal-body">
          <div
            style={{
              background: '#161616',
              border: '1px solid var(--border)',
              borderRadius: 6,
              padding: '8px 12px',
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
              fontSize: 11,
              color: 'var(--text-2)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span>
                Accelerator:{' '}
                <strong style={{ color: 'var(--accent)' }}>
                  {caps.gpuProvider || 'DirectML / CPU'}
                </strong>
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <div className="segmented" style={{ fontSize: 10.5 }}>
                  <button
                    className={`seg-btn ${currentBackend === 'auto' ? 'active' : ''}`}
                    style={{ padding: '2px 8px', fontSize: 10.5 }}
                    onClick={() => handleBackendChange('auto')}
                    title="Use GPU acceleration (DirectML on Windows / CoreML on macOS) with automatic CPU fallback"
                  >
                    Auto (GPU)
                  </button>
                  <button
                    className={`seg-btn ${currentBackend === 'cpu' ? 'active' : ''}`}
                    style={{ padding: '2px 8px', fontSize: 10.5 }}
                    onClick={() => handleBackendChange('cpu')}
                    title="Run AI models strictly on multi-threaded CPU (maximum compatibility)"
                  >
                    CPU (Safe)
                  </button>
                </div>
                <button
                  className="btn"
                  style={{ padding: '3px 8px', fontSize: 10.5 }}
                  disabled={checkingUpdates || !!downloadingId || !anyInstalled}
                  onClick={handleCheckUpdates}
                  title="Compare installed model ETag hashes against Hugging Face"
                >
                  <RefreshCw size={11} />
                  {checkingUpdates ? 'Checking…' : 'Check for Updates'}
                </button>
              </div>
            </div>
            <div style={{ fontSize: 10, color: 'var(--text-3)' }}>
              Public open-source Hugging Face repos (zero sign-in). Stored locally in: {modelsDir || '%LOCALAPPDATA%\\KehysRAW\\models'}
            </div>
            {updateCheckInfo && (
              <div style={{ fontSize: 10.5, color: 'var(--ok)', marginTop: 2 }}>{updateCheckInfo}</div>
            )}
          </div>

          {errorMsg && (
            <div
              style={{
                background: 'rgba(224, 82, 82, 0.14)',
                border: '1px solid rgba(224, 82, 82, 0.5)',
                borderRadius: 6,
                padding: '8px 12px',
                display: 'flex',
                alignItems: 'flex-start',
                gap: 8,
                color: '#fca5a5',
                fontSize: 11.5,
              }}
            >
              <AlertCircle size={15} style={{ flexShrink: 0, marginTop: 1 }} />
              <div style={{ wordBreak: 'break-word' }}>{errorMsg}</div>
            </div>
          )}

          {aiModels.map((m) => {
            const isDl = downloadingId === m.id;
            const hasUpdate = !!updateFlags[m.id];
            return (
              <div
                key={m.id}
                style={{
                  background: '#1d1d1d',
                  border: `1px solid ${
                    hasUpdate
                      ? 'rgba(229,169,60,0.65)'
                      : m.installed
                        ? 'rgba(82,183,136,0.4)'
                        : 'var(--border)'
                  }`,
                  borderRadius: 6,
                  padding: 12,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 12.5, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      {m.name}
                      {m.installed && <CheckCircle2 size={13} style={{ color: 'var(--ok)' }} />}
                      {hasUpdate && (
                        <span className="badge badge-raw">UPDATE AVAILABLE</span>
                      )}
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--text-2)', marginTop: 3 }}>{m.description}</div>
                    <div style={{ fontSize: 10, color: 'var(--text-3)', marginTop: 4 }}>
                      License: {m.license} • Size: ~{m.sizeMb} MB
                      {m.installedAt ? ` • Installed: ${m.installedAt}` : ''}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                    {isDl ? (
                      <button
                        className="btn"
                        style={{ color: 'var(--danger)' }}
                        onClick={() => cancelAiModelDownload()}
                      >
                        Cancel
                      </button>
                    ) : m.installed ? (
                      <>
                        {hasUpdate && (
                          <button
                            className="btn btn-primary"
                            disabled={!!downloadingId}
                            onClick={() => handleDownload(m.id)}
                          >
                            <Download size={12} /> Update
                          </button>
                        )}
                        <button
                          className="btn"
                          style={{ color: 'var(--danger)' }}
                          disabled={!!downloadingId}
                          onClick={() => handleDelete(m.id)}
                        >
                          <Trash2 size={12} /> Remove
                        </button>
                      </>
                    ) : (
                      <button
                        className="btn btn-primary"
                        disabled={!!downloadingId}
                        onClick={() => handleDownload(m.id)}
                      >
                        <Download size={12} /> Download
                      </button>
                    )}
                  </div>
                </div>

                {isDl && prog && prog.modelId === m.id && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 4 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, color: 'var(--accent)' }}>
                      <span>
                        File {prog.fileIndex}/{prog.fileCount}: {prog.fileName}
                      </span>
                      <span style={{ fontFamily: 'var(--font-mono)' }}>
                        {prog.totalBytes > 0
                          ? `${fmtMb(prog.downloadedBytes)} / ${fmtMb(prog.totalBytes)} (${prog.speedMbps.toFixed(1)} MB/s) • ${prog.percent.toFixed(1)}%`
                          : prog.downloadedBytes > 0
                            ? `${fmtMb(prog.downloadedBytes)} (${prog.speedMbps.toFixed(1)} MB/s)`
                            : 'Connecting…'}
                      </span>
                    </div>
                    <div style={{ height: 5, background: '#2b2b2b', borderRadius: 3, overflow: 'hidden' }}>
                      <div
                        style={{
                          height: '100%',
                          width: `${Math.min(100, Math.max(2, prog.percent))}%`,
                          background: 'var(--accent)',
                          transition: 'width 0.12s',
                        }}
                      />
                    </div>
                  </div>
                )}
              </div>
            );
          })}
          {showLogs && (
            <div
              style={{
                background: '#111111',
                border: '1px solid var(--border)',
                borderRadius: 6,
                padding: 10,
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 10.5, color: 'var(--text-2)' }}>
                <span>Diagnostic &amp; Crash Log ({caps.logPath || '%LOCALAPPDATA%\\KehysRAW\\logs\\kehys.log'})</span>
                <button
                  className="btn"
                  style={{ padding: '2px 8px', fontSize: 10 }}
                  onClick={() => openLogsFolder().catch(() => {})}
                >
                  <FolderOpen size={11} /> Open Logs Folder
                </button>
              </div>
              <pre
                style={{
                  margin: 0,
                  maxHeight: 160,
                  overflow: 'auto',
                  fontSize: 10,
                  lineHeight: 1.4,
                  fontFamily: 'var(--font-mono)',
                  color: '#c7d2fe',
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-all',
                }}
              >
                {logText || 'No log entries yet.'}
              </pre>
            </div>
          )}
        </div>

        <div className="modal-footer" style={{ justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', gap: 6 }}>
            <button className="btn" onClick={handleToggleLogs}>
              <FileText size={12} /> {showLogs ? 'Hide Logs' : 'Diagnostic Logs'}
            </button>
            <button className="btn" onClick={() => openLogsFolder().catch(() => {})}>
              <FolderOpen size={12} /> Open Log Folder
            </button>
          </div>
          <button className="btn" disabled={!!downloadingId} onClick={() => setAiModelsModalOpen(false)}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
