/**
 * 项目局部 ESLint 规则：单行 if/else 只允许简单控制流语句。
 *
 * 允许：if (x) return; / throw / break / continue；else if 继续链式判断。
 * 不允许：if (x) foo(); / if (x) value = 1; —— 必须加大括号或改成三元表达式。
 *
 * 规则带自动修复：直接把非简单语句包进块，交给 Prettier 排版。
 * 行太长时由 curly: ['error', 'multi-line'] 负责补大括号。
 */

const SIMPLE_STATEMENTS = new Set(['ReturnStatement', 'ThrowStatement', 'BreakStatement', 'ContinueStatement']);

function isSimpleBody(body, allowElseIf) {
  if (body.type === 'BlockStatement') return true;
  if (SIMPLE_STATEMENTS.has(body.type)) return true;
  return allowElseIf && body.type === 'IfStatement';
}

export default {
  rules: {
    'require-braces-for-non-simple-if': {
      meta: {
        type: 'layout',
        docs: {
          description: '单行 if/else 只允许 return/throw/break/continue，其余语句必须使用块',
        },
        fixable: 'code',
        schema: [],
        messages: {
          braces: '单行 if/else 只允许 return/throw/break/continue；赋值、调用等请加大括号或改成三元表达式。',
        },
      },
      create(context) {
        const sourceCode = context.sourceCode;

        const report = (node) => {
          context.report({
            node,
            messageId: 'braces',
            fix: (fixer) => fixer.replaceText(node, `{ ${sourceCode.getText(node)} }`),
          });
        };

        return {
          IfStatement(node) {
            if (!isSimpleBody(node.consequent, false)) {
              report(node.consequent);
            }
            if (node.alternate && !isSimpleBody(node.alternate, true)) {
              report(node.alternate);
            }
          },
        };
      },
    },
  },
};
