type Token = { type: 'number'; value: number } | { type: 'op' | 'paren'; value: string };

function tokenize(expression: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < expression.length) {
    const ch = expression[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if ((ch >= '0' && ch <= '9') || ch === '.') {
      let end = i;
      let dots = 0;
      while (end < expression.length) {
        const c = expression[end]!;
        if (c >= '0' && c <= '9') {
          end++;
        } else if (c === '.') {
          dots++;
          if (dots > 1) throw new Error('Invalid number');
          end++;
        } else {
          break;
        }
      }
      const raw = expression.slice(i, end);
      if (raw === '.') throw new Error('Invalid number');
      const value = Number(raw);
      if (!Number.isFinite(value)) throw new Error('Invalid number');
      tokens.push({ type: 'number', value });
      i = end;
      continue;
    }
    if (ch === '+' || ch === '-' || ch === '*' || ch === '/') {
      tokens.push({ type: 'op', value: ch });
      i++;
      continue;
    }
    if (ch === '(' || ch === ')') {
      tokens.push({ type: 'paren', value: ch });
      i++;
      continue;
    }
    throw new Error('Invalid expression: only numbers and basic operators allowed');
  }
  return tokens;
}

function evaluateTokens(tokens: Token[]): number {
  let pos = 0;

  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  function parseExpression(): number {
    let left = parseTerm();
    while (peek()?.type === 'op' && (peek()!.value === '+' || peek()!.value === '-')) {
      const op = consume()!.value;
      const right = parseTerm();
      left = op === '+' ? left + right : left - right;
    }
    return left;
  }

  function parseTerm(): number {
    let left = parseUnary();
    while (peek()?.type === 'op' && (peek()!.value === '*' || peek()!.value === '/')) {
      const op = consume()!.value;
      const right = parseUnary();
      left = op === '*' ? left * right : left / right;
    }
    return left;
  }

  function parseUnary(): number {
    if (peek()?.type === 'op' && (peek()!.value === '+' || peek()!.value === '-')) {
      const op = consume()!.value;
      const val = parseUnary();
      return op === '-' ? -val : val;
    }
    return parsePrimary();
  }

  function parsePrimary(): number {
    const token = peek();
    if (!token) throw new Error('Unexpected end of expression');
    if (token.type === 'number') {
      consume();
      return token.value;
    }
    if (token.type === 'paren' && token.value === '(') {
      consume();
      const val = parseExpression();
      const closing = consume();
      if (!closing || closing.type !== 'paren' || closing.value !== ')') {
        throw new Error('Mismatched parentheses');
      }
      return val;
    }
    throw new Error(`Unexpected token: ${String(token.value)}`);
  }

  const result = parseExpression();
  if (pos < tokens.length) {
    throw new Error(`Unexpected token: ${String(tokens[pos]!.value)}`);
  }
  return result;
}

/**
 * Safe mathematical expression evaluation
 *
 * Only allows numbers and basic operators, preventing code injection
 */
export function calculate(expression: string): number {
  try {
    // Defense-in-depth: only allow numbers, operators, parentheses, and spaces
    if (!/^[\d+\-*/().\s]+$/.test(expression)) {
      throw new Error(
        'Invalid expression: only numbers and basic operators allowed',
      );
    }

    const result = evaluateTokens(tokenize(expression));
    if (typeof result !== 'number' || !isFinite(result)) {
      throw new Error('Invalid calculation result');
    }
    // Precision control: round to 4 decimal places
    return Math.round(result * 10000) / 10000;
  } catch (error) {
    throw new Error(
      `Calculation error: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
