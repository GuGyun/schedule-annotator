import { actions } from '~/engine/annotator';

export function RebarTab() {
  return (
    <div id="tabRebar" className="sec hidden">
      <div className="step-title">
        철근 정착·이음표 — 도면에 들어갈 표 확인·수정
      </div>
      <input
        type="file"
        id="rbFi"
        accept=".json"
        hidden
        onChange={(e) => {
          const f = e.currentTarget.files?.[0];
          if (f) {
            actions.rbImport(f);
          }
          e.currentTarget.value = '';
        }}
      />
      <input
        type="file"
        id="rbFontFi"
        accept=".ttf,.otf"
        hidden
        onChange={(e) => {
          const f = e.currentTarget.files?.[0];
          if (f) {
            actions.rbPickFont(f);
          }
          e.currentTarget.value = '';
        }}
      />
      <div id="rbEd" />
      <div className="acts">
        <button type="button" onClick={() => actions.showTab('anno')}>
          ← 주석 삽입으로 돌아가기
        </button>
      </div>
    </div>
  );
}
