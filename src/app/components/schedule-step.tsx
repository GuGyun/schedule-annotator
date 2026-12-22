import {
  ArrowCounterClockwiseIcon,
  FloppyDiskIcon,
  PlusIcon,
} from '@phosphor-icons/react';

import { actions } from '~/engine/annotator';

// 선택 상태(active)는 엔진이 버튼 className으로 바꾼다
const MODES = [
  { mode: 'wall', id: 'modeWallBtn', label: '벽체' },
  { mode: 'beam', id: 'modeBeamBtn', label: '보' },
  { mode: 'column', id: 'modeColBtn', label: '기둥' },
  {
    mode: 'foundation',
    id: 'modeFdBtn',
    label: '기초',
    title:
      '일람표의 기초 상세(형태·배근·단면)를 평면도 빈 공간에 대표로 1개씩 삽입',
  },
];

export function ScheduleStep() {
  return (
    <div className="group" id="sec1">
      <h2 className="cap">
        <span className="num">1</span> 일람표 PDF
      </h2>

      <div className="cellrow">
        <span>종류</span>
        <fieldset className="seg live" aria-label="일람표 종류">
          <i className="thumb" aria-hidden="true" />
          {MODES.map(({ mode, id, label, title }) => (
            <button
              key={mode}
              type="button"
              id={id}
              title={title}
              className={`mode-btn${mode === 'wall' ? ' active' : ''}`}
              onClick={() => actions.setMode(mode)}
            >
              {label}
            </button>
          ))}
        </fieldset>
      </div>

      {/* 안쪽에 버튼이 들어올 수 있는 드롭 영역이라 button 요소로 바꿀 수 없다 */}
      {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */}
      <div className="dz" id="dz1" onClick={() => actions.pickFile('fi1')}>
        클릭 또는 파일 드래그 — 일람표 PDF (텍스트 레이어 포함본)
        <div style={{ color: '#888', marginTop: '4px' }}>
          Ctrl(또는 Cmd) 클릭으로 다중 선택
        </div>
      </div>
      <input type="file" id="fi1" accept=".pdf" multiple hidden />

      <div className="stat hidden" id="st1" />
      <div id="shSch1" />
      <div className="rep r2" id="mergeWarn" style={{ display: 'none' }} />
      <div className="dbg" id="dbg1" />

      <p className="foot fdonly">
        기초 일람표 PDF를 올리면 부호별 상세 칸(제목 행~단면)을 자동으로
        찾습니다. 일람표가 여러 장이면 함께 선택하세요. 층 선택은 필요 없습니다.
      </p>
      <div className="hidden" id="fdRes1" />

      <div className="nofd hidden" id="res1">
        <h3>파싱 결과</h3>
        <p className="foot">
          칸을 눌러 바로 수정하세요. Enter를 누르거나 다른 칸으로 이동하면
          반영됩니다.
        </p>
        <p className="foot">
          <span className="legend" style={{ background: '#fdecea' }} />
          미인식
          <span
            className="legend"
            style={{ background: '#fff3cd', borderColor: '#f9a825' }}
          />
          수정됨
          <span className="legend" style={{ border: '2px solid #f57c00' }} />
          검증 경고
        </p>
        <div className="tw">
          <table>
            <thead id="rawThead" />
            <tbody id="rawtbody" />
          </table>
        </div>
        <div className="foot" id="rawSum" />
        <div className="rep r2" id="rawWarn" style={{ display: 'none' }} />
        <div className="acts">
          <button
            type="button"
            className="ghost"
            onClick={() => actions.addRawRow()}
          >
            <PlusIcon weight="bold" aria-hidden /> 항목 추가
          </button>
          <button
            type="button"
            className="ghost"
            onClick={() => actions.saveJSON()}
          >
            <FloppyDiskIcon weight="bold" aria-hidden /> JSON으로 저장
          </button>
          <button
            type="button"
            className="ghost"
            onClick={() => actions.resetStep1()}
          >
            <ArrowCounterClockwiseIcon weight="bold" aria-hidden /> 다시
            불러오기
          </button>
        </div>

        <h3>작업 층수</h3>
        <p className="foot">
          여러 층은 쉼표(1, 2, B1)나 범위(1~5)로 입력하세요. 평면도 페이지마다
          층을 따로 지정할 수 있습니다(2단계).
        </p>
        <div className="foot" id="floorHint" />
        <div className="field">
          <input
            type="text"
            id="floorInput"
            aria-label="작업 층수"
            placeholder="예: 1  /  1, 2, B1  /  1~5"
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                actions.applyFloor();
              }
            }}
          />
          <button
            type="button"
            className="btn"
            onClick={() => actions.applyFloor()}
          >
            적용
          </button>
        </div>
        <div className="resbox" id="resBox" />

        <div className="hidden" id="resolvedSection">
          <h3>층수 적용 결과</h3>
          <div className="tw">
            <table>
              <thead id="resolvedThead" />
              <tbody id="restbody" />
            </table>
          </div>
          <div className="acts">
            <button
              type="button"
              className="btn pri"
              onClick={() => actions.goStep2()}
            >
              다음 → 평면도 업로드
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
