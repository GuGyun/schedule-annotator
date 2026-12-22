import { actions } from '~/engine/annotator';

export function ScheduleStep() {
  return (
    <div className="sec" id="sec1">
      <div className="step-title">
        <span className="num">1</span> 일람표 PDF 업로드
      </div>
      <div style={{ fontWeight: '600', fontSize: '12px', marginBottom: '8px' }}>
        일람표 종류
      </div>
      <div className="mode-row">
        <button
          type="button"
          className="mode-btn active"
          id="modeWallBtn"
          onClick={() => actions.setMode('wall')}
        >
          벽체
        </button>
        <button
          type="button"
          className="mode-btn"
          id="modeBeamBtn"
          onClick={() => actions.setMode('beam')}
        >
          보
        </button>
        <button
          type="button"
          className="mode-btn"
          id="modeColBtn"
          onClick={() => actions.setMode('column')}
        >
          기둥
        </button>
        <button
          type="button"
          className="mode-btn"
          id="modeFdBtn"
          onClick={() => actions.setMode('foundation')}
          title="일람표의 기초 상세(형태·배근·단면)를 평면도 빈 공간에 대표로 1개씩 삽입"
        >
          기초
        </button>
      </div>
      {/* 안쪽에 버튼이 들어올 수 있는 드롭 영역이라 button 요소로 바꿀 수 없다 */}
      {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */}
      <div className="dz" id="dz1" onClick={() => actions.pickFile('fi1')}>
        클릭 또는 파일 드래그 — 일람표 PDF (텍스트 레이어 포함본)
        <div style={{ fontSize: '11px', color: '#888', marginTop: '4px' }}>
          Ctrl(또는 Cmd) 클릭으로 다중 선택
        </div>
      </div>
      <input type="file" id="fi1" accept=".pdf" multiple hidden />
      <div className="stat hidden" id="st1" />
      <div id="shSch1" />
      <div className="rep r2" id="mergeWarn" style={{ display: 'none' }} />
      <div className="dbg" id="dbg1" />

      <div className="fdonly rb-note" style={{ marginTop: '8px' }}>
        기초 모드: 기초 일람표 PDF를 올리면 부호별 상세 칸(제목 행~단면)을
        자동으로 찾습니다. 일람표가 여러 장이면 함께 선택하세요. 층 선택은 필요
        없습니다.
      </div>
      <div className="hidden" id="fdRes1" />
      <div className="nofd hidden" id="res1">
        <div style={{ marginTop: '12px', fontSize: '12px', color: '#555' }}>
          파싱 결과 — 칸을 눌러 바로 수정하세요. (Enter 또는 다른 칸으로
          이동하면 반영){' '}
          <span className="legend" style={{ background: '#fdecea' }} />
          미인식{' '}
          <span
            className="legend"
            style={{ background: '#fff3cd', borderColor: '#f9a825' }}
          />
          수정됨{' '}
          <span className="legend" style={{ border: '2px solid #f57c00' }} />
          검증 경고
        </div>
        <div className="tw">
          <table>
            <thead id="rawThead" />
            <tbody id="rawtbody" />
          </table>
        </div>
        <div className="raw-sum" id="rawSum" />
        <div className="rep r2" id="rawWarn" style={{ display: 'none' }} />
        <div
          style={{
            marginTop: '6px',
            display: 'flex',
            gap: '8px',
            flexWrap: 'wrap',
          }}
        >
          <button
            type="button"
            className="ghost"
            onClick={() => actions.addRawRow()}
            style={{ fontSize: '12px' }}
          >
            + 항목 추가
          </button>
          <button
            type="button"
            className="ghost"
            onClick={() => actions.saveJSON()}
            style={{ fontSize: '12px' }}
          >
            💾 JSON으로 저장
          </button>
          <button
            type="button"
            className="ghost"
            onClick={() => actions.resetStep1()}
            style={{ fontSize: '12px' }}
          >
            ↺ 다시 불러오기
          </button>
        </div>
        <div
          style={{
            marginTop: '14px',
            padding: '12px',
            background: '#f5f5f5',
            border: '1px solid #ddd',
          }}
        >
          <div
            style={{ fontWeight: '700', fontSize: '12px', marginBottom: '6px' }}
          >
            작업 층수 선택{' '}
            <span style={{ fontWeight: '400', color: '#666' }}>
              — 여러 층은 쉼표(1, 2, B1)나 범위(1~5)로 입력. 평면도 페이지마다
              층을 따로 지정할 수 있습니다(STEP 2).
            </span>
          </div>
          <div
            id="floorHint"
            style={{
              fontSize: '11px',
              color: '#666',
              fontFamily: 'monospace',
              marginBottom: '8px',
            }}
          />
          <div className="input-row">
            <input
              type="text"
              id="floorInput"
              placeholder="예: 1  /  1, 2, B1  /  1~5"
              style={{ width: '200px' }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  actions.applyFloor();
                }
              }}
            />
            <button type="button" onClick={() => actions.applyFloor()}>
              적용
            </button>
          </div>
          <div className="resbox" id="resBox" />
        </div>
        <div className="hidden" id="resolvedSection">
          <div
            style={{
              fontWeight: '700',
              fontSize: '12px',
              margin: '12px 0 6px',
            }}
          >
            층수 적용 결과
          </div>
          <div className="tw">
            <table>
              <thead id="resolvedThead" />
              <tbody id="restbody" />
            </table>
          </div>
          <div className="acts">
            <button type="button" onClick={() => actions.goStep2()}>
              다음 → 평면도 업로드
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
