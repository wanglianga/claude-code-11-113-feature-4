import { useEffect, useState } from 'react';
import type { ProjectSummary } from '../storage/db';
import { listProjects } from '../storage/db';

interface Props {
  currentName: string;
  currentDirty: boolean;
  onClose: () => void;
  onSave: (name: string) => void;
  onLoad: (id: string) => void;
  onDelete: (id: string) => void;
  onNew: () => void;
}

export function ProjectsDialog({ currentName, currentDirty, onClose, onSave, onLoad, onDelete, onNew }: Props) {
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [name, setName] = useState(currentName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = async () => {
    try {
      setProjects(await listProjects());
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取工程列表失败');
    }
  };

  useEffect(() => {
    void refresh();
  }, []);

  const handleSave = async () => {
    setBusy(true);
    try {
      await onSave(name.trim() || '未命名工程');
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (id: string) => {
    setBusy(true);
    try {
      await onDelete(id);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal" onClick={onClose}>
      <div className="modal-sheet" onClick={(event) => event.stopPropagation()} role="dialog" aria-label="工程管理">
        <div className="modal-head">
          <h2>工程 · IndexedDB 本地存储</h2>
          <button className="btn small ghost" onClick={onClose}>关闭</button>
        </div>
        <div className="modal-body">
          <div className="save-row">
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="工程名称"
              aria-label="保存名称"
              spellCheck={false}
            />
            <button className="btn primary" onClick={() => void handleSave()} disabled={busy}>
              保存当前
            </button>
          </div>
          {currentDirty ? <p className="local-note">当前工程有未保存改动；保存会覆盖同名工程（同 id）。</p> : null}
          {error ? <div className="error-card">{error}</div> : null}

          <div className="panel-title" style={{ marginTop: 4 }}>
            <span>已保存工程</span>
            <span className="count">{projects.length}</span>
          </div>
          {projects.length === 0 ? (
            <p className="empty-note">还没有已保存的工程。先「保存当前」即可写入 IndexedDB。</p>
          ) : (
            <div className="project-list">
              {projects.map((project) => (
                <div key={project.id} className={`project-row ${project.name === currentName ? 'highlight' : ''}`}>
                  <div className="meta">
                    <div className="name">{project.name}</div>
                    <div className="sub">
                      {project.deviceCount} 器件 · {project.wireCount} 接线 · {new Date(project.updatedAt).toLocaleString('zh-CN')}
                    </div>
                  </div>
                  <button className="btn small" onClick={() => { onLoad(project.id); onClose(); }} disabled={busy}>
                    打开
                  </button>
                  <button className="btn small danger" onClick={() => void handleDelete(project.id)} disabled={busy}>
                    删除
                  </button>
                </div>
              ))}
            </div>
          )}

          <p className="local-note">
            载入时会校正接线：无效端口、重复接线、多源与反馈环会被移除，并在检视面板逐端口说明，确保画面接线都可被求值。
          </p>
        </div>
        <div className="modal-foot">
          <button className="btn" onClick={() => void refresh()} disabled={busy}>刷新列表</button>
          <button className="btn" onClick={() => { onNew(); onClose(); }} disabled={busy}>新建空白</button>
          <button className="btn primary" onClick={onClose}>完成</button>
        </div>
      </div>
    </div>
  );
}
