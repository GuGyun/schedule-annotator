import { ArrowCounterClockwiseIcon } from '@phosphor-icons/react';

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

const NUMBERS = [
  {
    id: 'optSize',
    label: '글자 크기 (pt)',
    value: 7,
    min: 4,
    max: 20,
    step: 0.5,
  },
  {
    id: 'optX',
    label: '가로 오프셋 (pt)',
    value: 10,
    min: -80,
    max: 80,
    step: 1,
  },
  {
    id: 'optY',
    label: '세로 오프셋 (pt)',
    value: 0,
    min: -40,
    max: 40,
    step: 1,
  },
];

const RESULTS = [
  { id: 'rOk', label: '삽입 완료' },
  { id: 'rMiss', label: '미매칭 위치' },
  { id: 'rTotal', label: '대상 태그 위치' },
];

export function OutputStep() {
  return (
    <div className="group disabled" id="sec3">
      <h2 className="cap">
        <span className="num">3</span> 주석 삽입
      </h2>

      <p className="foot fdonly">
        평면도에 쓰인 기초 부호의 일람표 상세를 벡터 그대로 발췌해, 빈 공간에
        가장 크게 들어가는 배율·배열로 삽입합니다. 그리드·축 번호·치수·도면명은
        가려질 수 있고, 부재 부호·주기·도면 내용은 피합니다.
      </p>

      <div className="nofd">
        {NUMBERS.map(({ id, label, value, ...range }) => (
          <div className="cellrow wide" key={id}>
            <label htmlFor={id}>{label}</label>
            <input type="number" id={id} defaultValue={value} {...range} />
          </div>
        ))}

        <div className="checks">
          {OPTIONS.map(({ id, label, title }) => (
            <label key={id} title={title}>
              <input type="checkbox" id={id} defaultChecked />
              {label}
            </label>
          ))}
        </div>
        <p className="foot">
          주석 색상은 자동입니다. 세로 태그는{' '}
          <b style={{ color: '#c00' }}>빨간색</b>, 가로 태그는{' '}
          <b style={{ color: '#00c' }}>파란색</b>.
        </p>
        <div className="foot" id="rbSum" />
      </div>

      <div className="pgbar-wrap" id="pgwrap">
        <div className="pgbar">
          <div className="pgfill" id="pgfill" />
        </div>
        <div className="foot" id="pgtxt" />
      </div>

      <div className="acts">
        <button
          type="button"
          className="btn pri"
          id="genbtn"
          onClick={() => actions.generate()}
        >
          주석 삽입 실행
        </button>
      </div>

      <div className="hidden" id="genres">
        <div className="nums">
          {RESULTS.map(({ id, label }) => (
            <div key={id}>
              <span id={`${id}L`}>{label}</span>
              <b id={id}>0</b>
            </div>
          ))}
        </div>
        <div className="foot" id="rExcl" />
        <div id="msn" />
        <div id="outSplit" />
        <div className="acts">
          <button
            type="button"
            className="btn ok"
            onClick={() => actions.downloadPDF()}
          >
            PDF 다운로드
          </button>
          <button
            type="button"
            className="btn ok hidden"
            id="zipBtn"
            onClick={() => actions.downloadSplitZip()}
          >
            장별 PDF 한 번에 (ZIP)
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => actions.resetStep3()}
          >
            <ArrowCounterClockwiseIcon weight="bold" aria-hidden /> 재실행
          </button>
        </div>
      </div>
    </div>
  );
}
