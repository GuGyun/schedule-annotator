import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { Navigation, views } from '~/app/components/navigation';
import { OutputStep } from '~/app/components/output-step';
import { PlanStep } from '~/app/components/plan-step';
import { RebarFiles } from '~/app/components/rebar-files';
import { ScheduleStep } from '~/app/components/schedule-step';
import { actions, mountAnnotator } from '~/engine/annotator';

const subscribeHash = (onChange: () => void) => {
  addEventListener('hashchange', onChange);

  return () => removeEventListener('hashchange', onChange);
};

// 화면 골격만 그린다. 결과 표·리포트는 엔진이 id로 찾아 채우고, 두 화면의 표시 여부도 엔진이 바꾼다.
export function App() {
  const root = useRef<HTMLElement>(null);
  const hash = useSyncExternalStore(subscribeHash, () => location.hash);
  const view = hash === '#rebar' ? 'rebar' : 'anno';
  const [message, notify] = useState('');

  useEffect(() => {
    const controller = new AbortController();

    if (root.current) {
      mountAnnotator(root.current, controller.signal);
    }

    return () => controller.abort();
  }, []);

  useEffect(() => actions.showTab(view), [view]);

  useEffect(() => {
    if (!import.meta.env.PROD || !('serviceWorker' in navigator)) {
      return;
    }

    const service = navigator.serviceWorker;

    const onMessage = (event: MessageEvent) => {
      if (event.data === 'cached') {
        notify('오프라인 준비 완료. 이제 인터넷 없이 열립니다');
      }
    };

    service.addEventListener('message', onMessage);
    service
      .register(new URL('sw.js', document.baseURI))
      .catch(() => notify('오프라인 준비에 실패했습니다'));

    return () => service.removeEventListener('message', onMessage);
  }, []);

  useEffect(() => {
    if (!message) {
      return;
    }

    const timer = setTimeout(() => notify(''), 3500);

    return () => clearTimeout(timer);
  }, [message]);

  return (
    <div className="app">
      <Navigation view={view} />

      <div className="workspace">
        <header>
          <h1>{views[view].title}</h1>
        </header>

        <main ref={root}>
          <section id="tabAnno">
            <div className="group guide">
              <b>AI 없이 PDF의 글자를 직접 읽습니다</b>
              <p>
                CAD 출력 시 &quot;텍스트를 선으로 변환&quot; 옵션을 꺼야 정상
                작동합니다. 인식이 안 되면 각 단계의 진단 패널을 확인하세요.
                도면은 외부로 전송되지 않습니다.
              </p>
            </div>
            <ScheduleStep />
            <PlanStep />
            <OutputStep />
          </section>

          <section id="tabRebar" className="hidden">
            <RebarFiles />
            <div className="group" id="rbEd" />
          </section>
        </main>
      </div>

      <output className={message ? 'toast on' : 'toast'}>{message}</output>
    </div>
  );
}
