/* Слот подмены формы по контракту: при наличии override рендерит форму расширения внутри ErrorBoundary
   с кнопкой безопасного отката на стандартную форму ядра. */
import * as React from 'react';
import type { FormContractId } from '@erp/shared';
import { getFormOverride } from './registry';

interface BoundaryState {
  hasError: boolean;
  message: string;
}

class FormOverrideBoundary extends React.Component<{ children: React.ReactNode; onFallback: () => void }, BoundaryState> {
  state: BoundaryState = { hasError: false, message: '' };

  static getDerivedStateFromError(err: unknown): BoundaryState {
    return { hasError: true, message: err instanceof Error ? err.message : String(err) };
  }

  override render() {
    if (this.state.hasError) {
      return (
        <div className="card col" style={{ gap: 10, padding: 16, margin: 16 }}>
          <div style={{ fontWeight: 600 }}>Ошибка в пользовательской форме расширения</div>
          <div className="muted" style={{ fontSize: 13 }}>{this.state.message}</div>
          <div>
            <button type="button" className="btn" onClick={this.props.onFallback}>
              Открыть стандартную форму
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export function EntityFormSlot<TProps extends object>({
  id,
  default: DefaultForm,
  props,
}: {
  id: FormContractId;
  default: React.ComponentType<TProps>;
  props: TProps;
}) {
  const [forceDefault, setForceDefault] = React.useState(false);
  const Override = forceDefault ? null : getFormOverride<TProps>(id);
  if (!Override) return <DefaultForm {...props} />;
  return (
    <FormOverrideBoundary onFallback={() => setForceDefault(true)}>
      <Override {...props} />
    </FormOverrideBoundary>
  );
}
