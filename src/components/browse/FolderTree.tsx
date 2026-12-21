import React, { useEffect, useRef, useState } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import {
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  HardDrive,
  RefreshCw,
  Star,
} from 'lucide-react';
import { listSubfolders } from '../../api/tauri';
import { useAppStore } from '../../store/appStore';
import type { FolderNode } from '../../types/edit';

interface TreeItemProps {
  node: FolderNode;
  depth: number;
  allowExpand?: boolean;
}

// Module-level tree state cache so expanded folders, loaded subfolders, and scroll position
// survive switching between Browse and Develop (when FolderTree unmounts/remounts).
const persistedExpandedPaths = new Set<string>();
const persistedChildrenCache = new Map<string, FolderNode[]>();
let persistedTreeScrollTop = 0;

const TreeItem: React.FC<TreeItemProps> = ({ node, depth, allowExpand = true }) => {
  const {
    currentFolder,
    openFolder,
    favoriteFolders,
    toggleFavoriteFolder,
    folderCounts,
    loadFolderCounts,
    treeRefreshNonce,
  } = useAppStore();

  const cacheKey = node.path.toLowerCase();
  const [expanded, setExpanded] = useState(() => persistedExpandedPaths.has(cacheKey));
  const [children, setChildren] = useState<FolderNode[] | null>(
    () => persistedChildrenCache.get(cacheKey) ?? null
  );
  const [loading, setLoading] = useState(false);

  const isActive = currentFolder.toLowerCase() === cacheKey;

  // Silently re-check immediate subfolders when Refresh is triggered (keeps expanded state intact!)
  useEffect(() => {
    if (treeRefreshNonce === 0) return;
    if (!isActive && !expanded) return;
    let cancelled = false;
    listSubfolders(node.path)
      .then((subs) => {
        if (cancelled) return;
        persistedChildrenCache.set(cacheKey, subs);
        setChildren(subs);
        if (subs.length > 0) {
          loadFolderCounts(subs.slice(0, 80).map((s) => s.path));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [treeRefreshNonce]);
  const isFav = favoriteFolders.some((f) => f.path.toLowerCase() === cacheKey);
  const count = folderCounts[node.path];
  const canShowChevron = allowExpand && (children === null ? node.hasChildren : children.length > 0);

  const toggleExpand = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!canShowChevron) return;
    if (!expanded && children === null) {
      setLoading(true);
      try {
        // Strictly lists immediate subfolders ONLY — never dives deeper!
        const subs = await listSubfolders(node.path);
        persistedChildrenCache.set(cacheKey, subs);
        setChildren(subs);
        // Asynchronously count direct photo files in the newly visible child folders (capped to first 80 to stay instant)
        if (subs.length > 0) {
          loadFolderCounts(subs.slice(0, 80).map((s) => s.path));
        }
      } catch {
        persistedChildrenCache.set(cacheKey, []);
        setChildren([]);
      } finally {
        setLoading(false);
      }
    }
    const nextExpanded = !expanded;
    if (nextExpanded) {
      persistedExpandedPaths.add(cacheKey);
    } else {
      persistedExpandedPaths.delete(cacheKey);
    }
    setExpanded(nextExpanded);
  };

  return (
    <div>
      <div
        className={`tree-row ${isActive ? 'active' : ''}`}
        style={{ paddingLeft: 8 + depth * 14 }}
        onClick={() => openFolder(node.path)}
        onDoubleClick={toggleExpand}
        title={node.path}
      >
        <div className="tree-row-left">
          <span
            style={{ width: 14, display: 'inline-flex', justifyContent: 'center', flexShrink: 0 }}
            onClick={canShowChevron ? toggleExpand : undefined}
          >
            {canShowChevron ? (
              expanded ? (
                <ChevronDown size={12} />
              ) : (
                <ChevronRight size={12} />
              )
            ) : null}
          </span>
          {node.isDrive ? (
            <HardDrive size={13} style={{ flexShrink: 0 }} />
          ) : expanded || isActive ? (
            <FolderOpen
              size={13}
              style={{ flexShrink: 0, color: isActive ? 'var(--accent)' : undefined }}
            />
          ) : (
            <Folder size={13} style={{ flexShrink: 0 }} />
          )}
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {node.name}
            {loading ? ' …' : ''}
          </span>
        </div>

        <div className="tree-row-right">
          {typeof count === 'number' && count > 0 && (
            <span className="folder-count-badge" title={`${count} photos in this folder`}>
              {count}
            </span>
          )}
          {!node.isDrive && (
            <button
              className={`fav-star-btn ${isFav ? 'is-fav' : ''}`}
              title={isFav ? 'Remove from Favorites' : 'Add to Favorites'}
              onClick={(e) => {
                e.stopPropagation();
                toggleFavoriteFolder({ name: node.name, path: node.path });
              }}
            >
              <Star size={11} fill={isFav ? 'currentColor' : 'none'} />
            </button>
          )}
        </div>
      </div>

      {expanded && children && children.length > 0 && (
        <div>
          {children.map((child) => (
            <TreeItem key={child.path} node={child} depth={depth + 1} />
          ))}
        </div>
      )}
    </div>
  );
};

export const FolderTree: React.FC = () => {
  const {
    quickRoots,
    favoriteFolders,
    currentFolder,
    openFolder,
    refreshFolder,
    toggleFavoriteFolder,
  } = useAppStore();

  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (scrollRef.current && persistedTreeScrollTop > 0) {
      scrollRef.current.scrollTop = persistedTreeScrollTop;
    }
  }, []);

  const pickAnyFolder = async () => {
    try {
      const selected = await open({ directory: true, multiple: false, title: 'Open Photo Folder' });
      if (typeof selected === 'string') {
        await openFolder(selected);
      }
    } catch {
      // cancelled
    }
  };

  const isCurrentFav =
    !!currentFolder &&
    favoriteFolders.some((f) => f.path.toLowerCase() === currentFolder.toLowerCase());

  const quick = quickRoots.filter((r) => !r.isDrive);
  const drives = quickRoots.filter((r) => r.isDrive);

  return (
    <aside className="side-panel" data-tour="folder-tree">
      <div className="panel-header">
        <span>Folders</span>
        <div style={{ display: 'flex', gap: 3 }}>
          {currentFolder && (
            <button
              className={`btn btn-ghost btn-icon ${isCurrentFav ? 'btn-active' : ''}`}
              style={{ width: 22, height: 22 }}
              onClick={() =>
                toggleFavoriteFolder({
                  name: currentFolder.split(/[\\/]/).filter(Boolean).pop() || currentFolder,
                  path: currentFolder,
                })
              }
              title={isCurrentFav ? 'Unpin Current Folder' : 'Pin Current Folder to Favorites'}
            >
              <Star size={12} fill={isCurrentFav ? 'currentColor' : 'none'} />
            </button>
          )}
          <button
            className="btn btn-ghost btn-icon"
            style={{ width: 22, height: 22 }}
            onClick={pickAnyFolder}
            title="Choose Folder…"
          >
            <FolderOpen size={13} />
          </button>
          <button
            className="btn btn-ghost btn-icon"
            style={{ width: 22, height: 22 }}
            onClick={refreshFolder}
            title="Refresh Current Folder"
          >
            <RefreshCw size={12} />
          </button>
        </div>
      </div>

      <div
        ref={scrollRef}
        className="panel-scroll"
        style={{ paddingBottom: 16 }}
        onScroll={(e) => {
          persistedTreeScrollTop = e.currentTarget.scrollTop;
        }}
      >
        {/* FAVORITES SECTION */}
        <div style={{ paddingTop: 6 }}>
          <div
            style={{
              padding: '4px 10px',
              fontSize: 10,
              fontWeight: 700,
              letterSpacing: '0.06em',
              color: 'var(--accent)',
              textTransform: 'uppercase',
              display: 'flex',
              alignItems: 'center',
              gap: 4,
            }}
          >
            <Star size={10} fill="currentColor" />
            Favorites
          </div>
          {favoriteFolders.length === 0 ? (
            <div style={{ padding: '3px 12px 6px', fontSize: 10.5, color: 'var(--text-3)' }}>
              Click ★ on any folder to pin it here
            </div>
          ) : (
            favoriteFolders.map((node) => (
              <TreeItem key={`fav:${node.path}`} node={node} depth={0} allowExpand={false} />
            ))
          )}
        </div>

        {quick.length > 0 && (
          <div style={{ paddingTop: 8 }}>
            <div
              style={{
                padding: '4px 10px',
                fontSize: 10,
                fontWeight: 700,
                letterSpacing: '0.06em',
                color: 'var(--text-3)',
                textTransform: 'uppercase',
              }}
            >
              Quick Access
            </div>
            {quick.map((node) => (
              <TreeItem key={node.path} node={node} depth={0} />
            ))}
          </div>
        )}

        {drives.length > 0 && (
          <div style={{ paddingTop: 10 }}>
            <div
              style={{
                padding: '4px 10px',
                fontSize: 10,
                fontWeight: 700,
                letterSpacing: '0.06em',
                color: 'var(--text-3)',
                textTransform: 'uppercase',
              }}
            >
              Computer Drives
            </div>
            {drives.map((node) => (
              <TreeItem key={node.path} node={node} depth={0} />
            ))}
          </div>
        )}
      </div>

      {currentFolder && (
        <div
          style={{
            padding: '6px 10px',
            borderTop: '1px solid var(--border)',
            fontSize: 10,
            color: 'var(--text-3)',
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
          title={currentFolder}
        >
          {currentFolder}
        </div>
      )}
    </aside>
  );
};
