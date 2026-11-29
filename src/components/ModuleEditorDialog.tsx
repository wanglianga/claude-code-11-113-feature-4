import { useMemo, useState } from 'react';
import type { HierGraph, ModulePort } from '../model/types';
import { halfAdderModule } from '../model/moduleSamples';
import type { ModuleDraft } from '../engine/moduleOps';
import { isModuleInstance } from '../model/types';

interface Props {
  modules: import('../model/types').ModuleDefinition[];
  editingModuleId?: string;
  onCommit: (draft: ModuleDraft) => string | null;
  onClose: () => void;
}

interface LocalDraft {
  id?: string;
  name: string;
  body: HierGraph;
  ports: ModulePort[];
}

function templateDraft(): LocalDraft {
  const template = halfAdderModule();
  return { id: undefined, name: '半加器', body: template.body, ports: template.ports.map((port) => ({ ...port })) };
}

function editDraft(modules: Props['modules'], moduleId: string): LocalDraft | null {
  const versions = modules.filter((module) => module.id === moduleId).map((module) => module.version);
  if (versions.length === 0) return null;
  const latest = Math.max(...versions);
  const def = modules.find((module) => module.id === moduleId && module.version === latest)!;
  return {
    id: def.id,
    name: def.name,
    body: def.body,
    ports: def.ports.map((port) => ({ ...port, bind: { ...port.bind }, extraBinds: port.extraBinds?.map((ref) => ({ ...ref })) })),
  };
}

export function ModuleEditorDialog({ modules, editingModuleId, onCommit, onClose }: Props) {
  const [draft, setDraft] = useState<LocalDraft>(() =>
    editingModuleId ? editDraft(modules, editingModuleId) ?? templateDraft() : templateDraft(),
  );
  const [error, setError] = useState<string | null>(null);
  const isNew = !draft.id;

  const primitiveCount = useMemo(
    () => draft.body.devices.filter((device) => !isModuleInstance(device)).length,
    [draft.body],
  );

  const setName = (name: string) => setDraft((current) => ({ ...current, name }));
  const renamePort = (index: number, label: string) =>
    setDraft((current) => ({
      ...current,
      ports: current.ports.map((port) => (port.index === index ? { ...port, label } : port)),
    }));
  const flipPort = (index: number) =>
    setDraft((current) => ({
      ...current,
      ports: current.ports.map((port) =>
        port.index === index ? { ...port, direction: port.direction === 'in' ? 'out' : 'in' } : port,
      ),
    }));
  const deletePort = (index: number) =>
    setDraft((current) => ({ ...current, ports: current.ports.filter((port) => port.index !== index) }));

  const handleSave = () => {
    const message = onCommit({ id: draft.id, name: draft.name, body: draft.body, ports: draft.ports });
    if (message) setError(message);
    else onClose();
  };

  return (
    <div className="modal" onClick={onClose}>
      <div className="modal-sheet" onClick={(event) => event.stopPropagation()} role="dialog" aria-label="模块编辑器">
        <div className="modal-head">
          <h2>{isNew ? '新建模块（半加器模板）' : `编辑模块接口 · ${draft.name}`}</h2>
          <button className="btn small ghost" onClick={onClose}>关闭</button>
        </div>
        <div className="modal-body">
          <div className="rename-row">
            <input aria-label="模块名称" value={draft.name} onChange={(event) => setName(event.target.value)} spellCheck={false} placeholder="模块名称" />
          </div>
          <p className="palette-hint">
            内部电路含 {primitiveCount} 个基础器件。端口的 <b>编号(index) 是稳定身份</b>：改名不会让实例掉线；
            删口或改方向会保留受影响实例的悬空接线，由你确认迁移，绝不按排列自动改接。
          </p>

          <div className="panel-title"><span>对外端口</span><span className="count">{draft.ports.length}</span></div>
          <div className="port-edit-list">
            {draft.ports.map((port) => (
              <div key={port.index} className="port-edit-row">
                <span className="port-pill">p{port.index}</span>
                <input
                  aria-label={`端口 p${port.index} 名称`}
                  value={port.label}
                  onChange={(event) => renamePort(port.index, event.target.value)}
                  spellCheck={false}
                />
                <span className="chip">{port.direction === 'in' ? '输入' : '输出'}</span>
                <button className="btn small ghost" onClick={() => flipPort(port.index)} title="反转方向（受影响实例将保留悬空冲突）">改向</button>
                <button className="btn small danger" onClick={() => deletePort(port.index)} title="删除端口（编号不复用）">删口</button>
              </div>
            ))}
          </div>

          {error ? <div className="error-card" role="alert">{error}</div> : null}
          <p className="palette-hint">
            保存会生成一个<b>新版本</b>（旧版本与钉在旧版的实例全部保留）；保存后相关实例显示「待验证更新」，需显式迁移。
          </p>
        </div>
        <div className="modal-foot">
          <button className="btn" onClick={onClose}>取消</button>
          <button className="btn primary" onClick={handleSave}>保存为新版本</button>
        </div>
      </div>
    </div>
  );
}
