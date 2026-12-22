import type { ChangeEvent } from 'react';

import { actions } from '~/engine/annotator';

// 같은 파일을 다시 골라도 동작하도록 읽은 뒤 값을 비운다
const read =
  (open: (file: File) => void) => (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];

    if (file) {
      open(file);
    }

    event.currentTarget.value = '';
  };

// 정착·이음표 화면의 불러오기 버튼이 여는 숨은 파일 입력
export function RebarFiles() {
  return (
    <>
      <input
        type="file"
        id="rbFi"
        accept=".json"
        hidden
        onChange={read(actions.rbImport)}
      />
      <input
        type="file"
        id="rbFontFi"
        accept=".ttf,.otf"
        hidden
        onChange={read(actions.rbPickFont)}
      />
    </>
  );
}
