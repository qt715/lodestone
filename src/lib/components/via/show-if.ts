type Values = Readonly<Record<string, number | undefined>>;
type Evaluate = (values: Values) => number | boolean | undefined;

export interface Condition {
  readonly ids: ReadonlySet<string>;
  test(values: Values): boolean;
}

const precedence: Record<string, number | undefined> = {
  '||': 1,
  '&&': 2,
  '|': 3,
  '^': 4,
  '&': 5,
  '==': 6,
  '!=': 6,
  '===': 6,
  '!==': 6,
  '<': 7,
  '<=': 7,
  '>': 7,
  '>=': 7,
  '+': 8,
  '-': 8,
  '*': 9,
  '/': 9,
  '%': 9,
};

function evaluate(operator: string, left: Evaluate, right: Evaluate, values: Values): number | boolean | undefined {
  const a = left(values);
  if (operator === '&&' && (a === false || a === 0)) return false;
  if (operator === '||' && a) return true;
  const b = right(values);
  if (operator === '||' && b) return true;
  if (operator === '&&' && (b === false || b === 0)) return false;
  if (a === undefined || b === undefined) return undefined;
  const x = Number(a),
    y = Number(b);
  switch (operator) {
    case '||':
      return Boolean(x || y);
    case '&&':
      return Boolean(x && y);
    case '==':
    case '===':
      return x === y;
    case '!=':
    case '!==':
      return x !== y;
    case '<':
      return x < y;
    case '<=':
      return x <= y;
    case '>':
      return x > y;
    case '>=':
      return x >= y;
    case '|':
      return x | y;
    case '^':
      return x ^ y;
    case '&':
      return x & y;
    case '+':
      return x + y;
    case '-':
      return x - y;
    case '*':
      return x * y;
    case '/':
      return x / y;
    case '%':
      return x % y;
  }
}

/** Parse definition expressions as data: no browser globals, calls or assignments. */
export function compileShowIf(source: string): Condition {
  const pattern = /\s*(\{[^{}]+\}|0x[\da-f]+|\d+(?:\.\d+)?|true\b|false\b|!==|===|==|!=|<=|>=|&&|\|\||[()!<>+*/%&|^-])/iy;
  const tokens: string[] = [];
  const input = source.trim();
  while (pattern.lastIndex < input.length) {
    const match = pattern.exec(input);
    if (!match) return { ids: new Set(), test: () => false };
    tokens.push(match[1]);
  }

  const ids = new Set<string>();
  let index = 0;
  function operand(): Evaluate {
    const token = tokens[index++];
    if (token === '(') {
      const inner = expression(1);
      if (tokens[index++] !== ')') throw new SyntaxError();
      return inner;
    }
    if (token === '!' || token === '-' || token === '+') {
      const inner = operand();
      return (values) => {
        const value = inner(values);
        if (value !== undefined) return token === '!' ? !value : token === '-' ? -Number(value) : Number(value);
      };
    }
    if (token?.startsWith('{')) {
      const id = token.slice(1, -1).trim();
      ids.add(id);
      return (values) => (Object.hasOwn(values, id) ? values[id] : undefined);
    }
    if (token === 'true' || token === 'false') return () => token === 'true';
    if (token && Number.isFinite(Number(token))) return () => Number(token);
    throw new SyntaxError();
  }

  function expression(minimum: number): Evaluate {
    let left = operand();
    while (index < tokens.length) {
      const operator = tokens[index];
      const priority = precedence[operator];
      if (priority === undefined || priority < minimum) break;
      index++;
      const lhs = left;
      const rhs = expression(priority + 1);
      left = (values) => evaluate(operator, lhs, rhs, values);
    }
    return left;
  }

  try {
    const result = expression(1);
    if (index === tokens.length) return { ids, test: (values) => Boolean(result(values)) };
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  return { ids: new Set(), test: () => false };
}
