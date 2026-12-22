import { actions } from '~/engine/annotator';

export function PlanStep() {
  return (
    <div className="sec disabled" id="sec2">
      <div className="step-title">
        <span className="num">2</span> 구조 평면도 PDF 업로드
      </div>
      {/* 안쪽에 버튼이 들어올 수 있는 드롭 영역이라 button 요소로 바꿀 수 없다 */}
      {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */}
      <div className="dz" id="dz2" onClick={() => actions.pickFile('fi2')}>
        클릭 또는 파일 드래그 — 구조 평면도 PDF (CAD 출력본)
      </div>
      <input type="file" id="fi2" accept=".pdf" hidden />
      <div className="stat hidden" id="st2" />
      <div
        className="hidden"
        id="dbg2"
        style={{
          background: '#fffde7',
          border: '1px solid #ffe082',
          padding: '10px 14px',
          marginTop: '10px',
          fontSize: '11px',
          fontFamily: 'monospace',
          maxHeight: '140px',
          overflowY: 'auto',
          lineHeight: '1.8',
        }}
      >
        <div id="dbgSummary2" style={{ marginBottom: '6px' }} />
        <div id="dbgText2" style={{ wordBreak: 'break-all' }} />
        <div style={{ marginTop: '6px' }}>
          <code
            id="dbgPattern"
            style={{ background: '#eee', padding: '2px 6px', fontSize: '11px' }}
          />{' '}
          <button
            type="button"
            className="ghost"
            onClick={(e) =>
              e.currentTarget
                .closest<HTMLElement>('#dbg2')
                ?.style.setProperty('display', 'none')
            }
            style={{ fontSize: '11px', padding: '2px 8px', marginLeft: '8px' }}
          >
            닫기
          </button>
        </div>
      </div>
      <div className="hidden" id="res2">
        <div className="tprev" id="tagprev" />
        <div id="pageFloors" />
        <div className="acts">
          <button type="button" onClick={() => actions.goStep3()}>
            다음 → 주석 생성
          </button>
        </div>
      </div>
    </div>
  );
}
