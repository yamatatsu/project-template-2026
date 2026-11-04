import 'react';

// React の CSSProperties は既知のプロパティしか持たないため、`style={{ '--sidebar-width': … }}` の
// ような CSS カスタムプロパティを渡すたびに型断定が要る。`--` 始まりのキーだけを許可して断定を不要にする。
declare module 'react' {
  interface CSSProperties {
    [customProperty: `--${string}`]: string | number | undefined;
  }
}
