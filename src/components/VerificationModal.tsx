import { useMemo, useState } from 'react';
import { runVerification } from '../engine/verify';
import { IconCheck } from './icons';

interface Props {
  onClose: () => void;
}

function Scope({ step }: { step: { visited: string[]; untouched: string[]; mode: string } }) {
  return (
    <div className="verify-scope">
      <span className={`badge mode-${step.mode}`}>{step.mode}</span>
      <span className="chip">拜访：{step.visited.join('、') || '无'}</span>
      {step.untouched.length > 0 ? <span className="chip">未拜访：{step.untouched.join('、')}</span> : null}
    </div>
  );
}

export function VerificationModal({ onClose }: Props) {
  const report = useMemo(() => runVerification(), []);
  const [expanded, setExpanded] = useState<string | null>(report.steps[0]?.id ?? null);
  const total = [...report.steps, report.guards, report.modules].reduce((sum, step) => sum + step.assertions.length, 0)
    + report.sanitize.assertions.length;
  const passed = [...report.steps, report.guards, report.modules].reduce(
    (sum, step) => sum + step.assertions.filter((entry) => entry.pass).length,
    0,
  ) + report.sanitize.assertions.filter((entry) => entry.pass).length;

  const toggle = (id: string) => setExpanded((current) => (current === id ? null : id));

  return (
    <div className="verification-modal" onClick={onClose}>
      <div className="verify-sheet" onClick={(event) => event.stopPropagation()} role="dialog" aria-label="自检报告">
        <div className="sheet-head">
          <div>
            <h2>自检报告 · 同一张图上的可复现轨迹</h2>
            <p>
              使用内置「左右双支路」样例，自动执行：改左侧 → 改右侧 → 制造悬空 X → 撤销 → 两路同时变；
              另含接线守卫与重开工程校验。每条结论都由引擎实际运行得出，不是脚本化文案。
            </p>
          </div>
          <button className="btn small ghost" onClick={onClose}>关闭</button>
        </div>

        <div className="sheet-body">
          <div className="verify-group-title">交互轨迹</div>
          {report.steps.map((step, index) => (
            <div key={step.id} className="verify-step">
              <div className="verify-step-head">
                <button className="btn small ghost" onClick={() => toggle(step.id)}>
                  {expanded === step.id ? '收起' : '展开'}
                </button>
                <h3>{index + 1}. {step.title}</h3>
                <span className="chip">探针 = {step.probe}</span>
              </div>
              <p className="verify-detail">{step.detail}</p>
              <Scope step={step} />
              {expanded === step.id ? (
                <>
                  <div className="assertion-list">
                    {step.assertions.map((entry, i) => (
                      <div key={i} className={`assertion ${entry.pass ? 'pass' : 'fail'}`}>
                        <IconCheck pass={entry.pass} />
                        <span className="assertion-text">
                          <b>{entry.label}</b>
                          <span className="assertion-detail">{entry.detail}</span>
                        </span>
                      </div>
                    ))}
                  </div>
                  {step.notes.length > 0 ? (
                    <ul className="note-list">
                      {step.notes.map((note, i) => <li key={i}>{note}</li>)}
                    </ul>
                  ) : null}
                </>
              ) : null}
            </div>
          ))}

          <div className="verify-group-title">接线守卫</div>
          <div className="verify-step">
            <div className="verify-step-head">
              <button className="btn small ghost" onClick={() => toggle(report.guards.id)}>
                {expanded === report.guards.id ? '收起' : '展开'}
              </button>
              <h3>{report.guards.title}</h3>
            </div>
            <p className="verify-detail">{report.guards.detail}</p>
            {expanded === report.guards.id ? (
              <>
                <div className="assertion-list">
                  {report.guards.assertions.map((entry, i) => (
                    <div key={i} className={`assertion ${entry.pass ? 'pass' : 'fail'}`}>
                      <IconCheck pass={entry.pass} />
                      <span className="assertion-text">
                        <b>{entry.label}</b>
                        <span className="assertion-detail">{entry.detail}</span>
                      </span>
                    </div>
                  ))}
                </div>
                {report.guards.notes.length > 0 ? (
                  <ul className="note-list">
                    {report.guards.notes.map((note, i) => <li key={i}>{note}</li>)}
                  </ul>
                ) : null}
              </>
            ) : null}
          </div>

          <div className="verify-group-title">子电路模块库</div>
          <div className="verify-step">
            <div className="verify-step-head">
              <button className="btn small ghost" onClick={() => toggle(report.modules.id)}>
                {expanded === report.modules.id ? '收起' : '展开'}
              </button>
              <h3>{report.modules.title}</h3>
              <span className="chip">探针 {report.modules.probe}</span>
            </div>
            <p className="verify-detail">{report.modules.detail}</p>
            {expanded === report.modules.id ? (
              <div className="assertion-list">
                {report.modules.assertions.map((entry, i) => (
                  <div key={i} className={`assertion ${entry.pass ? 'pass' : 'fail'}`}>
                    <IconCheck pass={entry.pass} />
                    <span className="assertion-text">
                      <b>{entry.label}</b>
                      <span className="assertion-detail">{entry.detail}</span>
                    </span>
                  </div>
                ))}
              </div>
            ) : null}
          </div>

          <div className="verify-group-title">重开工程校验</div>
          <div className="verify-step">
            <div className="verify-step-head">
              <button className="btn small ghost" onClick={() => toggle('sanitize')}>
                {expanded === 'sanitize' ? '收起' : '展开'}
              </button>
              <h3>{report.sanitize.title}</h3>
              <span className="chip">{report.sanitize.evaluable ? '可求值' : '不可求值'}</span>
            </div>
            <p className="verify-detail">{report.sanitize.detail}</p>
            {expanded === 'sanitize' ? (
              <>
                <div className="assertion-list">
                  {report.sanitize.assertions.map((entry, i) => (
                    <div key={i} className={`assertion ${entry.pass ? 'pass' : 'fail'}`}>
                      <IconCheck pass={entry.pass} />
                      <span className="assertion-text">
                        <b>{entry.label}</b>
                        <span className="assertion-detail">{entry.detail}</span>
                      </span>
                    </div>
                  ))}
                </div>
                {report.sanitize.repairs.length > 0 ? (
                  <ul className="note-list">
                    {report.sanitize.repairs.map((note, i) => <li key={i}>{note}</li>)}
                  </ul>
                ) : null}
              </>
            ) : null}
          </div>
        </div>

        <div className="sheet-foot">
          <span className={`verify-summary ${report.allPassed ? 'pass' : 'fail'}`}>
            {report.allPassed ? '全部通过' : '存在未通过项'} · {passed}/{total}
          </span>
          <span className="spacer" style={{ flex: 1 }} />
          <span className="local-note">
            报告在打开时即时运行一次：状态由 reducer 真实推进，断言读取每次的 run.visited / values。
          </span>
          <button className="btn primary" onClick={onClose}>完成</button>
        </div>
      </div>
    </div>
  );
}
