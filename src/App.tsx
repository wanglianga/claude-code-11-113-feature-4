import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { Bench } from './components/Bench';
import { benchReducer, initialState } from './state/bench';
import { demoGraph, documentOf, migrateDocument, type ProjectDocument } from './model/document';
import { SAMPLES, type SampleId } from './model/samples';
import type { DeviceKind, PortRef } from './model/types';
import { evaluateFull } from './engine/evaluate';
import { sanitizeHierarchical } from './engine/sanitize-hier';
import { flattenCircuit } from './engine/flatten';
import { commitModuleDefinition, type ModuleDraft } from './engine/moduleOps';
import { findFreeSpot } from './model/layout';
import { MODULE_CARD } from './model/modules';
import { createId } from './model/ids';
import { loadProject, saveProject, deleteProject, storageAvailable, lastProjectId } from './storage/db';

function bootState() {
  const graph = demoGraph();
  const hier = { devices: graph.devices, wires: graph.wires };
  const flat = flattenCircuit(hier, []);
  const full = evaluateFull(flat.graph, {}, '打开内置样例，按拓扑顺序全图重算');
  return {
    ...initialState(hier, [], full.values, full.run),
    projectName: '示例：左右双支路',
    hint: '已打开内置样例。可封装半加器、放置多份实例并双击下钻。',
  };
}

export default function App() {
  const [state, dispatch] = useReducer(benchReducer, undefined, bootState);
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [activeTrace, setActiveTrace] = useState<string | null>(null);
  const [storageReady] = useState(() => storageAvailable());
  const [bootMessage, setBootMessage] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const bootAttempted = useRef(false);
  const stateRef = useRef(state);
  stateRef.current = state;

  const loadDocument = useCallback((doc: Partial<ProjectDocument>, fallbackName: string) => {
    const migrated = migrateDocument(doc);
    const sanitized = sanitizeHierarchical(migrated);
    const flat = flattenCircuit(sanitized.hier, sanitized.modules);
    const full = evaluateFull(flat.graph, {}, '恢复工程后按拓扑顺序全图重算');
    dispatch({
      type: 'load',
      hier: sanitized.hier,
      modules: sanitized.modules,
      values: full.values,
      run: full.run,
      projectId: migrated.id,
      projectName: migrated.name || fallbackName,
      hint: sanitized.summary.length > 0 ? sanitized.summary.join('；') : `已打开「${migrated.name}」。`,
      repairs: sanitized.repairs,
      conflicts: sanitized.conflicts,
    });
    return sanitized;
  }, []);

  useEffect(() => {
    if (bootAttempted.current) return;
    bootAttempted.current = true;
    if (!storageAvailable()) {
      setBootMessage('当前浏览器环境不支持 IndexedDB；可继续本地模拟，但无法保存工程。');
      return;
    }
    const last = lastProjectId();
    if (!last) return;
    void (async () => {
      try {
        const doc = await loadProject(last);
        if (!doc) return;
        const sanitized = loadDocument(doc, doc.name);
        setBootMessage(sanitized.summary.length > 0 ? sanitized.summary.join('；') : null);
      } catch (error) {
        setBootMessage(`恢复上次工程失败：${error instanceof Error ? error.message : String(error)}`);
      }
    })();
  }, [loadDocument]);

  const showToast = useCallback((message: string) => {
    setToast(message);
    window.setTimeout(() => setToast(null), 2600);
  }, []);

  const handleSave = useCallback(
    async (name: string) => {
      const current = stateRef.current;
      const doc: ProjectDocument = documentOf(
        current.hier,
        name.trim() || '未命名工程',
        current.projectId,
        current.modules,
      );
      await saveProject(doc);
      dispatch({ type: 'saved', projectName: doc.name });
      showToast('已保存到浏览器 IndexedDB');
      return doc;
    },
    [showToast],
  );

  const handleLoadProject = useCallback(async (id: string) => {
    try {
      const doc = await loadProject(id);
      if (!doc) {
        showToast('工程不存在');
        return;
      }
      const sanitized = loadDocument(doc, doc.name);
      if (sanitized.summary.length > 0) showToast(sanitized.summary.join('；'));
    } catch (error) {
      showToast(`打开工程失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }, [loadDocument, showToast]);

  const handleDeleteProject = useCallback(
    async (id: string) => {
      await deleteProject(id);
      if (id === stateRef.current.projectId) {
        dispatch({ type: 'set-hint', hint: '当前工程的已保存副本已被删除；画布内容仍在。' });
      }
      showToast('已删除保存副本');
    },
    [showToast],
  );

  const handleNewProject = useCallback(() => {
    dispatch({ type: 'new-project' });
    setActiveTrace(null);
  }, []);

  const handleLoadSample = useCallback((sampleId: SampleId) => {
    const sample = SAMPLES.find((entry) => entry.id === sampleId);
    if (!sample) return;
    const hier = { devices: sample.graph.devices, wires: sample.graph.wires };
    const flat = flattenCircuit(hier, []);
    const full = evaluateFull(flat.graph, {}, '载入样例后全图重算');
    dispatch({
      type: 'load',
      hier,
      modules: [],
      values: full.values,
      run: full.run,
      projectId: createId('project'),
      projectName: `样例：${sample.title}`,
      hint: `已载入样例「${sample.title}」：${sample.detail}`,
    });
    setActiveTrace(null);
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        if (typing) return;
        event.preventDefault();
        dispatch({ type: event.shiftKey ? 'redo' : 'undo' });
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') {
        if (typing) return;
        event.preventDefault();
        dispatch({ type: 'redo' });
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        void handleSave(stateRef.current.projectName);
        return;
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        if (typing) return;
        const current = stateRef.current;
        if (current.selection.wireId) {
          event.preventDefault();
          dispatch({ type: 'delete-wire', wireId: current.selection.wireId });
        } else if (current.selection.deviceId) {
          event.preventDefault();
          dispatch({ type: 'delete-device', deviceId: current.selection.deviceId });
        }
        return;
      }
      if (event.key === 'Escape') {
        dispatch({ type: 'select', selection: {} });
        dispatch({ type: 'dismiss-error' });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [handleSave]);

  const handleDropDevice = useCallback((kindOrModule: string, x: number, y: number) => {
    if (kindOrModule.startsWith('module:')) {
      const moduleId = kindOrModule.slice('module:'.length);
      dispatch({ type: 'add-instance', moduleId, x, y });
      return;
    }
    dispatch({ type: 'add-device', kind: kindOrModule as DeviceKind, x, y });
  }, []);

  const handleAddInstance = useCallback((moduleId: string) => {
    const spot = findFreeSpot(MODULE_CARD.width, MODULE_CARD.minHeight, stateRef.current.hier.devices);
    dispatch({ type: 'add-instance', moduleId, x: spot.x, y: spot.y });
  }, []);

  const handleEncapsulate = useCallback((selectedIds: string[], name: string, origin: { x: number; y: number }) => {
    dispatch({ type: 'encapsulate', selectedIds, name, origin });
    setActiveTrace(null);
  }, []);

  const handleCommitModule = useCallback((draft: ModuleDraft): string | null => {
    try {
      commitModuleDefinition(stateRef.current.modules, draft);
      dispatch({ type: 'commit-module', draft });
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : '模块保存失败';
    }
  }, []);

  const handleMigrate = useCallback((instanceId: string, targetVersion: number) => {
    dispatch({ type: 'migrate-instance', instanceId, targetVersion });
  }, []);

  const port = {
    onSelect: (selection: { deviceId?: string; wireId?: string }) => dispatch({ type: 'select', selection }),
    onMove: (deviceId: string, x: number, y: number) => dispatch({ type: 'move-device', deviceId, x, y }),
    onToggle: (deviceId: string) => dispatch({ type: 'toggle-switch', deviceId }),
    onToggleInternalSwitch: (instanceId: string, localId: string) =>
      dispatch({ type: 'toggle-internal-switch', instanceId, localId }),
    onConnect: (from: PortRef, to: PortRef) => {
      dispatch({ type: 'connect', from, to });
      setActiveTrace(null);
    },
    onDeleteWire: (wireId: string) => dispatch({ type: 'delete-wire', wireId }),
    onDeleteDevice: (deviceId: string) => dispatch({ type: 'delete-device', deviceId }),
    onRename: (deviceId: string, name: string) => dispatch({ type: 'rename-device', deviceId, name }),
    onDropDevice: handleDropDevice,
    onSetMode: (mode: 'incremental' | 'full') => dispatch({ type: 'set-mode', mode }),
    onUndo: () => dispatch({ type: 'undo' }),
    onRedo: () => dispatch({ type: 'redo' }),
    onRecompute: () => dispatch({ type: 'recompute' }),
    onNewProject: handleNewProject,
    onLoadSample: handleLoadSample,
    onSave: handleSave,
    onLoadProject: handleLoadProject,
    onDeleteProject: handleDeleteProject,
    onOpenProjects: () => setProjectsOpen(true),
    onCloseProjects: () => setProjectsOpen(false),
    projectsOpen,
    onTrace: setActiveTrace,
    onRenameProject: (name: string) => dispatch({ type: 'set-project-name', name }),
    storageReady,
    onAddInstance: handleAddInstance,
    onEncapsulate: handleEncapsulate,
    onCommitModule: handleCommitModule,
    onMigrate: handleMigrate,
  };

  return (
    <>
      <Bench state={state} activeTraceDevice={activeTrace} {...port} />
      {bootMessage ? (
        <div className="toast" role="status">
          <span>{bootMessage}</span>
          <button className="btn small ghost" onClick={() => setBootMessage(null)}>知道了</button>
        </div>
      ) : null}
      {toast ? <div className="toast" role="status">{toast}</div> : null}
    </>
  );
}
