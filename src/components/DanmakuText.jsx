import React, { useState } from 'react';
import * as i18n from '../i18n';
const tc = v => (typeof i18n?.tc === 'function' ? i18n.tc(v) : v);

const CDN = 'https://lf3-static.bytednsdoc.com/obj/eden-cn/ukj-slcvu-oadvyn/ljhwZthlaukjlkulzlp/share/emoji/8662';

function DanmakuEmoji({ id, emoji }) {
  const [loaded, setLoaded] = useState(false);
  return <span className="danmaku-emoji">
    {!loaded && emoji}
    <img src={`${CDN}/emoji_dr_${id}.png`} alt={emoji}
      crossOrigin="anonymous" referrerPolicy="no-referrer" hidden={!loaded} onLoad={() => setLoaded(true)} />
  </span>;
}

export default function renderDanmaku({ text, images }) {
  if (!images?.length) return tc(text);
  const parts = [];
  let start = 0;
  for (const { offset, id, emoji } of images) {
    parts.push(tc(text.slice(start, offset)), <DanmakuEmoji key={`${offset}-${id}`} id={id} emoji={emoji} />);
    start = offset + emoji.length;
  }
  return [...parts, tc(text.slice(start))];
}
