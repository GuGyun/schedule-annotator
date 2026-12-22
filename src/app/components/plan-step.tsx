import { actions } from '~/engine/annotator';

export function PlanStep() {
  return (
    <div className="group disabled" id="sec2">
      <h2 className="cap">
        <span className="num">2</span> 구조 평면도 PDF
      </h2>

      {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */}
      <div className="dz" id="dz2" onClick={() => actions.pickFile('fi2')}>
        클릭 또는 파일 드래그 — 구조 평면도 PDF (CAD 출력본)
      </div>
      <input type="file" id="fi2" accept=".pdf" hidden />

      <div className="stat hidden" id="st2" />
      <div className="dbg hidden" id="dbg2">
        <div id="dbgSummary2" />
        <div id="dbgText2" />
        <div>
          <code id="dbgPattern" />{' '}
          <button
            type="button"
            className="ghost"
            onClick={(e) =>
              e.currentTarget
                .closest<HTMLElement>('#dbg2')
                ?.style.setProperty('display', 'none')
            }
          >
            닫기
          </button>
        </div>
      </div>

      <div className="hidden" id="res2">
        <div className="tprev" id="tagprev" />
        <div id="pageFloors" />
        <div className="acts">
          <button
            type="button"
            className="btn pri"
            onClick={() => actions.goStep3()}
          >
            다음 → 주석 생성
          </button>
        </div>
      </div>
    </div>
  );
}
