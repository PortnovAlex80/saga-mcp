import { isDeepStrictEqual } from 'node:util';
import type { Step } from './types.js';

/**
 * Проверка вывода операции. Возвращает ВСЕ замечания по-русски; [] = принято.
 * Никакого выполнения кода из карты или ответа: только структурные проверки,
 * для JSON — исключительно JSON.parse (без eval, Function и т.п.).
 */
export function check(step: Step, content: string, inputs: Record<string, string>): string[] {
  const remarks: string[] = [];
  const where = `операция «${step.id}»`;

  for (const rule of step.check) {
    switch (rule.kind) {
      case 'nonempty': {
        if (content.trim().length === 0) {
          remarks.push(`${where}: вывод пуст или состоит только из пробелов.`);
        }
        break;
      }
      case 'contains': {
        if (!content.includes(rule.value)) {
          remarks.push(`${where}: вывод не содержит «${rule.value}».`);
        }
        break;
      }
      case 'json': {
        let parsed: unknown;
        try {
          parsed = JSON.parse(content);
        } catch {
          remarks.push(`${where}: вывод не является корректным JSON (markdown-ограждения и текст вокруг JSON недопустимы).`);
          break;
        }
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          remarks.push(`${where}: JSON должен быть объектом.`);
          break;
        }
        const obj = parsed as Record<string, unknown>;
        for (const field of rule.required) {
          if (!Object.prototype.hasOwnProperty.call(obj, field)) {
            remarks.push(`${where}: отсутствует обязательное поле «${field}».`);
          } else if (isBlank(obj[field])) {
            remarks.push(`${where}: поле «${field}» отсутствует по значению — пустая строка, пробелы или null (значения 0 и false разрешены).`);
          }
        }
        break;
      }
      case 'sameFields': {
        try {
          const source = JSON.parse(inputs[rule.input]);
          const target = JSON.parse(content);
          for (const key of rule.fields) {
            if (!Object.hasOwn(source, key) || !Object.hasOwn(target, key) ||
                isBlank(source[key]) || !isDeepStrictEqual(source[key], target[key])) {
              remarks.push(`${where}: поле «${key}» должно совпадать с входом «${rule.input}».`);
            }
          }
        } catch {
          remarks.push(`${where}: для сравнения с «${rule.input}» нужны два объекта JSON.`);
        }
        break;
      }
      case 'equalsInput': {
        const expected = inputs[rule.input];
        if (expected === undefined) {
          remarks.push(`${where}: вход «${rule.input}» не задан.`);
        } else if (content !== expected) {
          remarks.push(`${where}: вывод не совпадает точно (посимвольно) со входом «${rule.input}».`);
        }
        break;
      }
    }
  }

  return remarks;
}

/** Пусто = null/undefined либо строка из одних пробелов. 0 и false — НЕ пусто. */
function isBlank(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') return value.trim().length === 0;
  if (typeof value === 'object') return Object.keys(value).length === 0;
  return false;
}
