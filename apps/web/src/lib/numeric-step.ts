/* Числовые и денежные поля (как в 1С):
   - стрелки вверх/вниз меняют число (шаг 1, с Shift — 10, ниже нуля не уходит);
   - запрет ввода нечисловых символов и санитизация вставки;
   - после десятичного разделителя ввод цифры заменяет существующую цифру справа (.00 + "5" → .50, затем "7" → .57);
   - повторное нажатие точки/запятой переносит курсор сразу после разделителя. */

export function stepNumeric(value: string, dir: 1 | -1, big = false): string | null {
  const raw = value.trim().replace(/\s/g, '');
  if (raw !== '' && !/^-?\d*[.,]?\d*$/.test(raw)) return null;
  const sep = raw.includes(',') ? ',' : '.';
  const frac = raw.split(/[.,]/)[1] ?? '';
  const n = raw === '' || raw === '-' || raw === sep ? 0 : Number(raw.replace(',', '.'));
  if (!Number.isFinite(n)) return null;
  const next = Math.max(0, n + dir * (big ? 10 : 1));
  const out = next.toFixed(frac.length);
  return sep === ',' ? out.replace('.', ',') : out;
}

/** Меняет значение поля так, чтобы сработал onChange React (нативный setter + событие input) */
export function setInputValue(el: HTMLInputElement, value: string, caret?: number): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  if (caret !== undefined) {
    const place = () => {
      if (document.activeElement === el) {
        try {
          el.setSelectionRange(caret, caret);
        } catch {
          /* ignore non-selectable inputs */
        }
      }
    };
    place();
    requestAnimationFrame(place);
  }
}

/** Обработчик стрелок для числового поля; true — клавиша обработана */
export function handleNumericArrow(e: React.KeyboardEvent<HTMLInputElement>): boolean {
  if ((e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || e.altKey || e.ctrlKey || e.metaKey) return false;
  const el = e.currentTarget;
  if (el.disabled || el.readOnly) return false;
  const next = stepNumeric(el.value, e.key === 'ArrowUp' ? 1 : -1, e.shiftKey);
  if (next === null) return false;
  e.preventDefault();
  if (next !== el.value) setInputValue(el, next);
  return true;
}

/** Ограничивает ввод в decimal-поле цифрами/разделителем и включает режим замены после точки (.00 → .50) */
export function handleDecimalKeyDown(e: React.KeyboardEvent<HTMLInputElement>): void {
  if (handleNumericArrow(e)) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key.length !== 1) return; // Backspace, Delete, Tab, Enter, Arrows, Home, End…
  const el = e.currentTarget;
  if (el.disabled || el.readOnly) return;

  const val = el.value;
  const start = el.selectionStart ?? val.length;
  const end = el.selectionEnd ?? val.length;

  // Минус разрешён только в самом начале, если его ещё нет и min не запрещает отрицательные
  if (e.key === '-') {
    const allowNeg = el.min === '' || Number(el.min) < 0;
    const hasMinusOutsideSelection = (val.slice(0, start) + val.slice(end)).includes('-');
    if (!allowNeg || start !== 0 || hasMinusOutsideSelection) e.preventDefault();
    return;
  }

  // Десятичный разделитель (. или ,): если уже есть вне выделения — перепрыгиваем курсором сразу после него
  if (e.key === '.' || e.key === ',') {
    const sepIdx = val.search(/[.,]/);
    if (sepIdx !== -1 && (sepIdx < start || sepIdx >= end)) {
      e.preventDefault();
      const pos = sepIdx + 1;
      el.setSelectionRange(pos, pos);
    }
    return;
  }

  // Запрещаем любые нечисловые символы
  if (!/^\d$/.test(e.key)) {
    e.preventDefault();
    return;
  }

  // Режим замены (overwrite) после точки/запятой: когда курсор без выделения стоит перед существующей цифрой дробной части
  const sepIdx = val.search(/[.,]/);
  if (sepIdx !== -1 && start === end && start > sepIdx && start < val.length) {
    e.preventDefault();
    const next = val.slice(0, start) + e.key + val.slice(start + 1);
    setInputValue(el, next, start + 1);
  }
}

/** Очищает вставленный из буфера текст в decimal-поле: оставляет только число с одним разделителем */
export function handleDecimalPaste(e: React.ClipboardEvent<HTMLInputElement>): void {
  const el = e.currentTarget;
  if (el.disabled || el.readOnly) return;
  const raw = e.clipboardData.getData('text');
  if (!raw) return;
  e.preventDefault();
  const val = el.value;
  const start = el.selectionStart ?? val.length;
  const end = el.selectionEnd ?? val.length;
  const allowNeg = el.min === '' || Number(el.min) < 0;
  const cleaned = raw.replace(/\s+/g, '').replace(/[^0-9.,-]/g, '');
  const combined = val.slice(0, start) + cleaned + val.slice(end);
  const neg = allowNeg && combined.startsWith('-') ? '-' : '';
  const body = combined.replace(/-/g, '');
  const sepIdx = body.search(/[.,]/);
  const next = sepIdx < 0 ? neg + body : neg + body.slice(0, sepIdx + 1) + body.slice(sepIdx + 1).replace(/[.,]/g, '');
  const caret = Math.min(next.length, start + cleaned.length);
  setInputValue(el, next, caret);
}

/** Округляет число до заданного числа знаков после точки с добивкой нулями (100 → 100.00, 100.567 → 100.57) */
export function formatDecimal(value: string, decimals: number): string {
  const raw = value.trim().replace(/\s+/g, '').replace(',', '.');
  if (!raw || raw === '-' || raw === '.') return '';
  const n = Number(raw);
  if (!Number.isFinite(n)) return value;
  return n.toFixed(decimals);
}
