import { useEffect, useRef } from 'react';

import { OutputStep } from '~/app/components/output-step';
import { PlanStep } from '~/app/components/plan-step';
import { RebarTab } from '~/app/components/rebar-tab';
import { ScheduleStep } from '~/app/components/schedule-step';
import { actions, mountAnnotator } from '~/engine/annotator';

// 화면 골격만 그린다. 결과 표·리포트는 엔진이 id로 찾아 채우므로 이 트리에는 상태를 두지 않는다.
export function Annotator() {
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const controller = new AbortController();

    if (root.current) {
      mountAnnotator(root.current, controller.signal);
    }

    return () => controller.abort();
  }, []);

  return (
    <div className="wrap" ref={root}>
      <h2>
        Wall Schedule Annotator{' '}
        <span style={{ fontWeight: '400', fontSize: '12px', color: '#888' }}>
          ver.3.0 — TEXT MODE (No AI)
        </span>
      </h2>
      <div className="notice">
        ⚠ <b>텍스트 모드</b> — AI 없이 PDF 텍스트 레이어를 직접 파싱합니다.
        <br />
        CAD 출력 시 <b>&quot;텍스트를 선으로 변환&quot; 옵션을 OFF</b> 해야 정상
        작동합니다.
        <br />
        인식이 안 될 경우 아래 진단 패널을 확인하거나, AI
        버전(Wall_vision.html)을 사용하세요.
      </div>

      <div className="tabs">
        <button
          type="button"
          className="tab active"
          data-t="anno"
          onClick={() => actions.showTab('anno')}
        >
          주석 삽입
        </button>
        <button
          type="button"
          className="tab"
          data-t="rebar"
          onClick={() => actions.showTab('rebar')}
        >
          철근 정착·이음표
        </button>
      </div>
      <RebarTab />
      <div id="tabAnno">
        <ScheduleStep />
        <PlanStep />
        <OutputStep />
      </div>
    </div>
  );
}
