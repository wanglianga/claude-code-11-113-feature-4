import { DEVICE_DEFINITIONS, DEVICE_KINDS } from '../model/devices';
import type { DeviceKind } from '../model/types';
import { SAMPLES, type SampleId } from '../model/samples';
import type { ModuleDefinition } from '../model/types';
import { DeviceGlyph } from './icons';

interface Props {
  onAdd: (kind: DeviceKind) => void;
  onLoadSample: (sampleId: SampleId) => void;
  modules: ModuleDefinition[];
  onAddInstance: (moduleId: string) => void;
  onEncapsulate: () => void;
  onOpenLibrary: () => void;
  onEditModule: (moduleId: string) => void;
  hasSelection: boolean;
}

export function Palette({ onAdd, onLoadSample, modules, onAddInstance, onEncapsulate, onOpenLibrary, onEditModule, hasSelection }: Props) {
  const latestOf = (moduleId: string) =>
    modules.filter((module) => module.id === moduleId).reduce((max, module) => Math.max(max, module.version), 0);
  const moduleIds = Array.from(new Set(modules.map((module) => module.id)));

  return (
    <aside className="card palette" aria-label="器件与模块库">
      <div>
        <div className="section-label">
          <span>基础器件</span>
          <span>拖入画布</span>
        </div>
        {DEVICE_KINDS.map((kind) => {
          const def = DEVICE_DEFINITIONS[kind];
          return (
            <button
              key={kind}
              className="palette-item"
              draggable
              onDragStart={(event) => {
                event.dataTransfer.setData('application/x-logic-kind', kind);
                event.dataTransfer.effectAllowed = 'copy';
              }}
              onClick={() => onAdd(kind)}
              title={`${def.label}：${def.description}（点击放到空位，或拖入画布）`}
            >
              <span className="palette-icon">
                <DeviceGlyph kind={kind} />
              </span>
              <span className="palette-meta">
                <span className="palette-name">{def.label}</span>
                <span className="palette-desc">{def.description}</span>
              </span>
            </button>
          );
        })}
        <p className="palette-hint">
          左侧为输入，右侧为输出 Q。从输出端口拖到输入端口提交接线；点击开关拨动 0 / 1。
        </p>
      </div>

      <div>
        <div className="section-label">
          <span>模块库</span>
          <button className="btn small ghost" onClick={onOpenLibrary}>新建/编辑</button>
        </div>
        <div className="module-lib-actions">
          <button className="btn small" onClick={onEncapsulate} disabled={!hasSelection} title="把选中器件封装为子电路模块">
            封装选中器件
          </button>
        </div>
        {moduleIds.length === 0 ? (
          <p className="palette-hint">还没有模块。在画布选中若干器件后点「封装选中器件」，或用「新建/编辑」从模板创建半加器。</p>
        ) : (
          <div className="sample-list">
            {moduleIds.map((moduleId) => {
              const def = modules.filter((module) => module.id === moduleId).slice(-1)[0];
              const version = latestOf(moduleId);
              return (
                <div className="module-lib-row" key={moduleId}>
                  <button
                    className="sample-button"
                    draggable
                    onDragStart={(event) => {
                      event.dataTransfer.setData('application/x-logic-module', moduleId);
                      event.dataTransfer.effectAllowed = 'copy';
                    }}
                    onClick={() => onAddInstance(moduleId)}
                    title={`放置「${def.name}」实例（钉住 v${version}）；双击实例可下钻`}
                  >
                    <span className="sample-title">{def.name} <span className="chip">v{version}</span></span>
                    <span className="sample-detail">点击或拖入画布放置实例；共享定义、状态各自独立</span>
                  </button>
                  <button
                    className="btn small ghost"
                    onClick={() => onEditModule(moduleId)}
                    title="基于最新版编辑接口并保存为新版本（旧实例将提示待迁移）"
                  >
                    编辑
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div>
        <div className="section-label">
          <span>样例电路</span>
          <span>替换画布</span>
        </div>
        <div className="sample-list">
          {SAMPLES.map((sample) => (
            <button
              key={sample.id}
              className="sample-button"
              onClick={() => onLoadSample(sample.id)}
              title={sample.detail}
            >
              <span className="sample-title">{sample.title}</span>
              <span className="sample-detail">{sample.detail}</span>
            </button>
          ))}
        </div>
      </div>

      <div>
        <div className="section-label"><span>操作</span><span>快捷键</span></div>
        <div className="help-grid">
          <span><b>拖动器件</b>只改位置，不动接线。</span>
          <span><b>双击模块</b>下钻查看内部信号。</span>
          <span><b>输出端口</b>是接线起点。</span>
          <span><b>Delete</b> 删除选中器件或接线。</span>
          <span><b>Ctrl+Z / Ctrl+Shift+Z</b> 撤销 / 重做。</span>
          <span><b>Ctrl+S</b> 保存到 IndexedDB。</span>
        </div>
      </div>
    </aside>
  );
}
