import { DiadocAdapter } from './diadoc-adapter';
import { EdoLiteAdapter } from './edolite-adapter';
import { registerEdoAdapter } from './fake-adapter';
import { SbisAdapter } from './sbis-adapter';

// Регистрируем встроенные адаптеры операторов ЭДО (Диадок, СБИС, ЭДО Лайт)
registerEdoAdapter(new DiadocAdapter());
registerEdoAdapter(new SbisAdapter());
registerEdoAdapter(new EdoLiteAdapter());

export * from './adapter';
export * from './fake-adapter';
export * from './diadoc-mapper';
export * from './diadoc-adapter';
export * from './sbis-adapter';
export * from './edolite-adapter';
export * from './service';
export * from './outgoing';
export * from './incoming';
export * from './sync';
