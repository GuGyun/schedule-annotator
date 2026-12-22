import { actions } from '~/engine/annotator';

const OPTIONS = [
  { id: 'haloChk', label: '흰색 외곽선', title: undefined },
  { id: 'avoidChk', label: '겹침 자동 회피', title: undefined },
  {
    id: 'priorChk',
    label: '기존 주석 회피',
    title:
      '벽체 주석을 넣은 PDF에 기둥·보 주석을 이어서 넣을 때, 앞서 넣은 주석을 피해서 배치',
  },
  {
    id: 'titleChk',
    label: '표제 박스(우측 상단)',
    title: '도면 우측 상단에 적용 층과 생성 날짜 표시',
  },
  {
    id: 'rebarChk',
    label: '철근 정착·이음 표',
    title:
      '철근 표기·재료강도·정착·이음·갈고리 표를 표제 박스 근처 여백에 삽입 (도면당 1회)',
  },
];
export function OutputStep() {
  return (
    <div className="sec disabled" id="sec3">
      <div className="step-title">
        <span className="num">3</span> 주석 삽입 &amp; PDF 생성
      </div>
      <div className="fdonly rb-note" style={{ marginBottom: '10px' }}>
        기초 모드: 평면도에 쓰인 기초 부호의 일람표 상세를 벡터 그대로 발췌해,
        빈 공간에 가장 크게 들어가는 배율·배열로 삽입합니다. 그리드·축
        번호·치수·도면명은 가려질 수 있고, 부재 부호·주기·도면 내용은 피합니다.
      </div>
      <div
        className="nofd"
        style={{ fontSize: '12px', color: '#666', marginBottom: '10px' }}
      >
        색상: 세로 태그 →{' '}
        <span style={{ color: '#c00', fontWeight: '700' }}>빨간색</span> / 가로
        태그 → <span style={{ color: '#00c', fontWeight: '700' }}>파란색</span>{' '}
        (자동)
      </div>
      <div className="opts nofd">
        <div className="opt">
          <label htmlFor="optSize">글자 크기 (pt)</label>
          <input
            type="number"
            id="optSize"
            defaultValue="7"
            min="4"
            max="20"
            step="0.5"
          />
        </div>
        <div className="opt">
          <label htmlFor="optX">가로 오프셋 (pt)</label>
          <input type="number" id="optX" defaultValue="10" min="-80" max="80" />
        </div>
        <div className="opt">
          <label htmlFor="optY">세로 오프셋 (pt)</label>
          <input type="number" id="optY" defaultValue="0" min="-40" max="40" />
        </div>
      </div>
      <div className="rb-sum nofd" id="rbSum" />
      <div className="pgbar-wrap" id="pgwrap">
        <div className="pgbar">
          <div className="pgfill" id="pgfill" />
        </div>
        <div className="pgtxt" id="pgtxt" />
      </div>
      <div className="acts" style={{ marginTop: '14px', alignItems: 'center' }}>
        {OPTIONS.map(({ id, label, title }) => (
          <label
            key={id}
            className="nofd"
            title={title}
            style={{
              fontSize: '12px',
              display: 'flex',
              alignItems: 'center',
              gap: '5px',
              marginRight: '10px',
              cursor: 'pointer',
            }}
          >
            <input type="checkbox" id={id} defaultChecked />
            {label}
          </label>
        ))}
        <button type="button" id="genbtn" onClick={() => actions.generate()}>
          주석 삽입 실행
        </button>
      </div>
      <div className="hidden" id="genres">
        <div className="result-nums">
          <div className="rn">
            <div className="n" id="rOk" style={{ color: '#1a7a3c' }}>
              0
            </div>
            <div className="l" id="rOkL">
              삽입 완료
            </div>
          </div>
          <div className="rn">
            <div className="n" id="rMiss" style={{ color: '#b00' }}>
              0
            </div>
            <div className="l" id="rMissL">
              미매칭 위치
            </div>
          </div>
          <div className="rn">
            <div className="n" id="rTotal">
              0
            </div>
            <div className="l" id="rTotalL">
              대상 태그 위치
            </div>
          </div>
        </div>
        <div className="rep-n" id="rExcl" style={{ padding: '6px 0 0' }} />
        <div id="msn" />
        <div id="outSplit" />
        <div className="acts">
          <button
            type="button"
            className="ok"
            onClick={() => actions.downloadPDF()}
          >
            PDF 다운로드
          </button>
          <button
            type="button"
            className="ok hidden"
            id="zipBtn"
            onClick={() => actions.downloadSplitZip()}
          >
            장별 PDF 한 번에 (ZIP)
          </button>
          <button
            type="button"
            className="ghost"
            onClick={() => actions.resetStep3()}
          >
            ↺ 재실행
          </button>
        </div>
      </div>
    </div>
  );
}
