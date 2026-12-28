import React from 'react';

/** 두 아이 그림 로고 (docs/brand). 앱 아이콘과 같은 그림이다. 옆에 이름이 늘 있어 읽어 주는 글은 비운다 */
export const LogoMark: React.FC<{ size?: number }> = ({ size = 32 }) => (
  <img src="/logo.svg" width={size} height={size} alt="" style={{ borderRadius: '22%', flex: 'none' }} />
);
