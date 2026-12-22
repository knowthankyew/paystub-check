import { describe, it, expect } from 'vitest';
import {
  FLSA_BINDING_FEDERAL_SALARY_THRESHOLD,
  FLSA_VACATED_2024_SALARY_THRESHOLD,
  FLSA_RULES,
} from '../../src/legal/flsa';
import { analyzePaystubText } from '../../src/legal/parser';

describe('FLSA Legal Thresholds & Rules', () => {
  it('enforces the $35,568/yr federal salary boundary ($35,567 fails vs $35,568 passes) and does not enforce vacated $43,888/yr rule', () => {
    const buildSalaryStatement = (annualSalary: number) => `
      WAGE STATEMENT
      Classification: Salaried Exempt
      Base Salary: $${annualSalary.toLocaleString('en-US')} per year
      Hours Worked: 45
    `;

    // $35,567 ($1 below binding federal threshold) must fail exemption in federal-floor state TX
    const belowFloor = analyzePaystubText(buildSalaryStatement(35567), 'TX');
    expect(belowFloor.extractedPay.calculatedAnnualSalary).toBe(35567);
    expect(belowFloor.flsaCompliance.applicableSalaryThreshold).toBe(FLSA_BINDING_FEDERAL_SALARY_THRESHOLD);
    expect(belowFloor.flsaCompliance.isExemptThresholdMet).toBe(false);
    expect(belowFloor.classificationType).toBe('Salaried Non-Exempt (Misclassified)');
    expect(belowFloor.redFlags.some((rf) => rf.id.startsWith('salaried_under_exemption_threshold'))).toBe(true);
    expect(belowFloor.redFlags.some((rf) => rf.id === 'salaried_under_threshold')).toBe(true);

    // $35,568 (exact binding federal floor = $684/wk * 52) must pass exemption
    const atFloor = analyzePaystubText(buildSalaryStatement(35568), 'TX');
    expect(atFloor.extractedPay.calculatedAnnualSalary).toBe(35568);
    expect(atFloor.flsaCompliance.applicableSalaryThreshold).toBe(FLSA_BINDING_FEDERAL_SALARY_THRESHOLD);
    expect(atFloor.flsaCompliance.isExemptThresholdMet).toBe(true);
    expect(atFloor.classificationType).toBe('Salaried Exempt');
    expect(atFloor.redFlags).toEqual([]);

    // $43,887 ($1 below vacated 2024 threshold) must still pass because vacated rule does NOT drive enforcement
    const belowVacated = analyzePaystubText(buildSalaryStatement(FLSA_VACATED_2024_SALARY_THRESHOLD - 1), 'TX');
    expect(belowVacated.extractedPay.calculatedAnnualSalary).toBe(43887);
    expect(belowVacated.flsaCompliance.applicableSalaryThreshold).toBe(FLSA_BINDING_FEDERAL_SALARY_THRESHOLD);
    expect(belowVacated.flsaCompliance.applicableSalaryThreshold).toBeLessThan(FLSA_VACATED_2024_SALARY_THRESHOLD);
    expect(belowVacated.flsaCompliance.isExemptThresholdMet).toBe(true);
    expect(belowVacated.classificationType).toBe('Salaried Exempt');
    expect(belowVacated.redFlags).toEqual([]);
  });

  it('flags illegal cash drawer shortage deductions under 29 C.F.R. § 531.35 and ignores benign phrases', () => {
    const shortageRule = FLSA_RULES.find((r) => r.id === 'illegal_register_shortage_deduction');
    expect(shortageRule).toBeDefined();
    expect(shortageRule?.statute).toContain('29 C.F.R. § 531.35');
    expect(shortageRule?.severity).toBe('unlawful');

    // Positive matches
    expect(shortageRule?.pattern.test('Deduction: Register Shortage -$45.00')).toBe(true);
    expect(shortageRule?.pattern.test('Cash drawer short -$20.00')).toBe(true);
    expect(shortageRule?.pattern.test('Till shortage $15.00')).toBe(true);

    // Benign negative samples (compliant wage statement phrases that must NOT match)
    const benignSamples = [
      'Cashier Shift: Register #3 Regular Pay: $640.00',
      'Federal Tax Withholding: $320.00',
      'Health Insurance Premium Deduction: $85.00',
    ];
    for (const phrase of benignSamples) {
      expect(shortageRule?.pattern.test(phrase)).toBe(false);
    }
    const cleanResult = analyzePaystubText(benignSamples.join('\n'), 'TX');
    expect(cleanResult.redFlags.some((rf) => rf.id.startsWith('illegal_register_shortage_deduction'))).toBe(false);
  });

  it('flags mandatory uniform and tool deductions and ignores benign phrases', () => {
    const uniformRule = FLSA_RULES.find((r) => r.id === 'illegal_uniform_equipment_deduction');
    expect(uniformRule).toBeDefined();
    expect(uniformRule?.statute).toContain('29 C.F.R. § 531.32');

    // Positive matches
    expect(uniformRule?.pattern.test('Uniform Fee: $25.00')).toBe(true);
    expect(uniformRule?.pattern.test('Tool Rental charge: $15.00')).toBe(true);
    expect(uniformRule?.pattern.test('Damaged property charge: $50.00')).toBe(true);
    expect(uniformRule?.pattern.test('Badge deposit: $30.00')).toBe(true);

    // Benign negative samples
    const benignSamples = [
      'Employer-Provided Uniform Allowance: $0.00',
      'Safety Equipment Reimbursement: $40.00',
      'Company Badge Issued: No Charge',
      '401(k) Retirement Deduction: $150.00',
    ];
    for (const phrase of benignSamples) {
      expect(uniformRule?.pattern.test(phrase)).toBe(false);
    }
    const cleanResult = analyzePaystubText(benignSamples.join('\n'), 'TX');
    expect(cleanResult.redFlags.some((rf) => rf.id.startsWith('illegal_uniform_equipment_deduction'))).toBe(false);
  });

  it('flags salaried exempt claims without overtime as potential misclassification and ignores benign phrases', () => {
    const misclassRule = FLSA_RULES.find((r) => r.id === 'salaried_under_exemption_threshold');
    expect(misclassRule).toBeDefined();
    expect(misclassRule?.statute).toContain('29 U.S.C. § 213(a)(1)');
    expect(misclassRule?.severity).toBe('misclassification');

    // Positive matches
    expect(misclassRule?.pattern.test('Position: Salaried Exempt')).toBe(true);
    expect(misclassRule?.pattern.test('Exempt from overtime')).toBe(true);

    // Benign negative samples
    const benignSamples = [
      'Position: Hourly Non-Exempt',
      'Eligible for 1.5x overtime over 40 hours',
      'Regular Hourly Wage Statement - Bi-Weekly',
    ];
    for (const phrase of benignSamples) {
      expect(misclassRule?.pattern.test(phrase)).toBe(false);
    }
    const cleanResult = analyzePaystubText(benignSamples.join('\n'), 'TX');
    expect(cleanResult.redFlags.some((rf) => rf.id.startsWith('salaried_under_exemption_threshold'))).toBe(false);
  });

  it('flags straight-time overtime compensation as statutory violation under 29 U.S.C. § 207(a)(1) and ignores benign phrases', () => {
    const otRule = FLSA_RULES.find((r) => r.id === 'missing_overtime_multiplier');
    expect(otRule).toBeDefined();
    expect(otRule?.statute).toContain('29 U.S.C. § 207(a)(1)');
    expect(otRule?.severity).toBe('unlawful');

    // Positive matches
    expect(otRule?.pattern.test('Overtime at straight time')).toBe(true);
    expect(otRule?.pattern.test('Flat rate overtime applied')).toBe(true);
    expect(otRule?.pattern.test('Overtime paid with no 1.5x rate')).toBe(true);

    // Benign negative samples
    const benignSamples = [
      'Overtime Hours Worked: 5.0 Hours @ 1.5x ($262.50)',
      'Regular Hourly Pay: 40.0 hrs @ $25.00/hr',
      'Double Time Hours: 2.0 hrs @ 2.0x ($100.00)',
    ];
    for (const phrase of benignSamples) {
      expect(otRule?.pattern.test(phrase)).toBe(false);
    }
    const cleanResult = analyzePaystubText(benignSamples.join('\n'), 'TX');
    expect(cleanResult.redFlags.some((rf) => rf.id.startsWith('missing_overtime_multiplier'))).toBe(false);
  });

  it('flags unexplained mandatory administrative or processing fees under 29 C.F.R. § 531.35 and ignores benign phrases', () => {
    const feeRule = FLSA_RULES.find((r) => r.id === 'unexplained_mandatory_fee');
    expect(feeRule).toBeDefined();
    expect(feeRule?.statute).toContain('29 C.F.R. § 531.35');
    expect(feeRule?.severity).toBe('caution');

    // Positive matches
    expect(feeRule?.pattern.test('Administrative fee deduction: $12.00')).toBe(true);
    expect(feeRule?.pattern.test('Payroll processing fee: $5.00')).toBe(true);
    expect(feeRule?.pattern.test('Service charge deduction: $10.00')).toBe(true);

    // Benign negative samples
    const benignSamples = [
      'FICA Social Security (6.2%): $189.88',
      'Direct Deposit Checking Account: $1,850.00',
      'HSA Pre-Tax Contribution: $50.00',
    ];
    for (const phrase of benignSamples) {
      expect(feeRule?.pattern.test(phrase)).toBe(false);
    }
    const cleanResult = analyzePaystubText(benignSamples.join('\n'), 'TX');
    expect(cleanResult.redFlags.some((rf) => rf.id.startsWith('unexplained_mandatory_fee'))).toBe(false);
  });
});
