import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import * as prompt from '../src/prompt.ts';

const fixture = JSON.parse(fs.readFileSync('test/fixtures/prompts.json', 'utf8')) as Record<
  string,
  string
>;

describe('prompt verbatim port (AC6)', () => {
  for (const [key, expected] of Object.entries(fixture)) {
    it(`${key} matches Python prompt.py exactly`, () => {
      expect((prompt as Record<string, unknown>)[key], key).toBe(expected);
    });
  }
});

// ─── 占位符契约 ───────────────────────────────────────────────────────────────
// `src/agents.ts:285-293` 用 `String.replace(占位符, 值)` 填模板 —— 找不到占位符时
// **静默不替换**(不抛错)。2026-11-28 审计把它列为头号隐形风险:改一个模板名或删一句
// 注记,角色只会安静地收到半截提示词,现有测试全绿。
// 下面几条把两个“替换点”钉死:谁该带标记、谁不该带。
describe('提示词占位符契约(alerts: agents.ts 的 replace 是静默的)', () => {
  it('system_prompt 含 agents.ts 要替换的三个占位符', () => {
    for (const ph of ['{system_message}', '{market_rules}', '{current_date}']) {
      expect(prompt.system_prompt, `system_prompt 少了 ${ph}:替换会静默变空操作`).toContain(ph);
    }
  });

  it('会计口径注记只出现在基本面分析师模板里', () => {
    // agents.ts 只对基本面分析师做 hk/us 口径替换;注记跑到别的模板 = 那段修正失效。
    expect(prompt.fundamental_analysis_expert_message).toContain(prompt.ACCOUNTING_CONVENTION_NOTE);
    const others = [
      prompt.system_prompt,
      prompt.trend_analysis_expert_message,
      prompt.technical_indicator_analyst_message,
      prompt.information_analyst_message,
      prompt.bullish_trader_message,
      prompt.bearish_trader_message,
      prompt.bullish_revise_message,
      prompt.bearish_revise_message,
      prompt.investment_manager_message,
    ];
    for (const text of others) expect(text).not.toContain(prompt.ACCOUNTING_CONVENTION_NOTE);
  });

  it('{market_cycle} 只出现在投资经理模板里', () => {
    expect(prompt.investment_manager_message).toContain('{market_cycle}');
    const others = [
      prompt.system_prompt,
      prompt.fundamental_analysis_expert_message,
      prompt.trend_analysis_expert_message,
      prompt.technical_indicator_analyst_message,
      prompt.information_analyst_message,
      prompt.bullish_trader_message,
      prompt.bearish_trader_message,
      prompt.bullish_revise_message,
      prompt.bearish_revise_message,
    ];
    for (const text of others) expect(text).not.toContain('{market_cycle}');
  });

  it('市场规则三键齐备(cn/hk/us),否则替换成 undefined', () => {
    for (const market of ['cn', 'hk', 'us'] as const) {
      expect(prompt.marketPromptRules(market).market_cycle.length).toBeGreaterThan(0);
    }
    // cn 的 market_rules 有意为空串:大陆口径就是原文,不需要额外规则块。
    expect(prompt.marketPromptRules('cn').market_rules).toBe('');
    for (const market of ['hk', 'us'] as const) {
      expect(prompt.marketPromptRules(market).market_rules.length).toBeGreaterThan(0);
    }
  });
});

describe('marketPromptRules（S4 市场提示词规则）', () => {
  it('cn:market_cycle 与改造前逐字节一致,market_rules 空串(拼接零差异)', () => {
    expect(prompt.marketPromptRules('cn')).toEqual({
      market_cycle: '考虑中国市场的特殊周期性',
      market_rules: '',
    });
  });

  it('hk:market_cycle/market_rules 文案(交收 T+2)', () => {
    expect(prompt.marketPromptRules('hk')).toEqual({
      market_cycle: '考虑港股市场的特殊周期性（T+2 交收、无涨跌停限制、港币计价）',
      market_rules: '本次分析对象为港股。注意：港股实行 T+2 交收、无日涨跌幅限制、交易时段 9:30-12:00/13:00-16:00（半日市 12:00 收市）；财报以半年报+年报为主（部分公司自愿披露季报）；报价货币为港币。',
    });
  });

  it('us:market_cycle/market_rules 文案(交收 T+1)', () => {
    expect(prompt.marketPromptRules('us')).toEqual({
      market_cycle: '考虑美股市场的特殊周期性（T+1 交收、无涨跌停限制、美元计价、盘前盘后交易与财报季效应）',
      market_rules: '本次分析对象为美股。注意：美股实行 T+1 交收、无日涨跌幅限制；存在盘前盘后交易；财报为季度制；报价货币为美元；注意拆股/合股与 ADR 对价格序列的影响。',
    });
  });

  it('marketAccountingNote:cn 原文字面, hk/us 单期口径', () => {
    expect(prompt.marketAccountingNote('cn')).toBe('- 注意财务信息中是当年的累加后数据，需要对应调整');
    expect(prompt.marketAccountingNote('hk')).toContain('单期口径');
    expect(prompt.marketAccountingNote('us')).toContain('单季口径');
  });
});
