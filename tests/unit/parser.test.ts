import { describe, it, expect } from 'vitest';
import { analyzePaystubText } from '../../src/legal/parser';
import { SAMPLE_PAYSTUBS } from '../../src/legal/samplePaystubs';

describe('Paystub Parser & Reality Engine', () => {
  it('identifies salaried misclassification below California statutory threshold ($70,304/yr)', () => {
    const sample = SAMPLE_PAYSTUBS[0]; // $40,000/yr salary
    const result = analyzePaystubText(sample.text, 'CA');

    expect(result.documentType).toBe('Wage Statement');
    expect(result.flsaCompliance.isExemptThresholdMet).toBe(false);
    expect(result.flsaCompliance.applicableSalaryThreshold).toBe(70304);
    expect(result.redFlags.some((rf) => rf.id.startsWith('salaried_under_exemption_threshold'))).toBe(true);
    expect(result.complianceScore).toBeLessThan(70);
  });

  it('detects unlawful deductions for register shortages and uniforms', () => {
    const sample = SAMPLE_PAYSTUBS[1]; // Cash drawer shortage & uniform rental
    const result = analyzePaystubText(sample.text, 'CA');

    expect(result.deductionsList.length).toBeGreaterThan(0);
    expect(result.redFlags.some((rf) => rf.id.startsWith('illegal_register_shortage_deduction'))).toBe(true);
    expect(result.redFlags.some((rf) => rf.id.startsWith('illegal_uniform_equipment_deduction'))).toBe(true);
  });

  it('detects California daily overtime violation and FICA mismatch', () => {
    const sample = SAMPLE_PAYSTUBS[2]; // 10 hrs/day with zero overtime in CA
    const result = analyzePaystubText(sample.text, 'CA');

    expect(result.flsaCompliance.hasOvertimeViolation).toBe(true);
    expect(result.flsaCompliance.hasFicaMathMismatch).toBe(true);
    expect(result.redFlags.some((rf) => rf.id.includes('state_daily_overtime'))).toBe(true);
  });

  it('detects offer letter exemption trap and illegal badge deposit', () => {
    const sample = SAMPLE_PAYSTUBS[3]; // Receptionist offer letter
    const result = analyzePaystubText(sample.text, 'CA');

    expect(result.documentType).toBe('Offer Letter / Contract');
    expect(result.flsaCompliance.isExemptThresholdMet).toBe(false);
    expect(result.redFlags.some((rf) => rf.id.startsWith('illegal_uniform_equipment_deduction'))).toBe(true);
  });

  it('rates a fully compliant wage statement with high compliance score', () => {
    const compliantText = `
REGULAR HOURLY WAGE STATEMENT
Employee: Pat Taylor | Position: Staff Accountant
Pay Period: 09/01/2026 - 09/14/2026 (Bi-Weekly)
Pay Type: Hourly Non-Exempt | Hourly Rate: $35.00 / Hour
Regular Hours Worked: 80.0 Hours ($2,800.00)
Overtime Hours Worked: 5.0 Hours @ 1.5x ($262.50)
Gross Pay: $3,062.50
FIT Withholding: $320.00
FICA Social Security (6.2%): $189.88
FICA Medicare (1.45%): $44.41
CA SDI (1.1%): $33.69
CA State Tax: $110.00
Net Pay: $2,364.52
    `;
    const result = analyzePaystubText(compliantText, 'CA');

    expect(result.redFlags.filter((rf) => rf.severity === 'unlawful').length).toBe(0);
    expect(result.complianceScore).toBeGreaterThanOrEqual(85);
  });

  it('resilience: handles empty or whitespace text safely without crashing or returning NaN', () => {
    const emptyResult = analyzePaystubText('', 'CA');
    expect(emptyResult.complianceScore).toBe(100);
    expect(emptyResult.extractedPay.grossPay).toBe(0);
    expect(emptyResult.extractedPay.netPay).toBe(0);
    expect(emptyResult.extractedPay.calculatedAnnualSalary).toBe(0);
    expect(emptyResult.redFlags).toEqual([]);

    const whitespaceResult = analyzePaystubText('   \n\t  ', 'NY');
    expect(whitespaceResult.complianceScore).toBe(100);
    expect(whitespaceResult.extractedPay.grossPay).toBe(0);
  });

  it('resilience: safely parses malformed, non-numeric, or negative wage figures with exact bounds', () => {
    const malformedText = `
      Gross Pay: $NaN
      Net Pay: $-500.00
      Hourly Rate: $abc
      Regular Hours: $invalid
      FICA: $-25.00
    `;
    const result = analyzePaystubText(malformedText, 'TX');
    expect(result.extractedPay.grossPay).toBe(0);
    expect(result.extractedPay.netPay).toBe(0);
    expect(result.extractedPay.hourlyRate).toBeUndefined();
    expect(result.extractedPay.hoursWorked).toBeUndefined();
    expect(result.extractedPay.overtimeHours).toBeUndefined();
    expect(result.extractedPay.calculatedAnnualSalary).toBe(0);
    expect(result.deductionsList).toEqual([
      {
        name: 'FICA',
        amount: 25,
        isStatutoryTax: true,
        isIllegalDeduction: false,
        explanation: undefined,
      },
    ]);
    expect(result.complianceScore).toBe(100);

    // Mixed partial-malformed fixture: valid fields parse to exact numbers while $NaN / $-500.00 stay sanitized (0)
    const partialMalformedGrossValid = `
      Pay Period: Bi-Weekly
      Gross Pay: $2,400.00
      Net Pay: $-500.00
      Hourly Rate: $30.00
      Regular Hours: 80
      Overtime Hours: $NaN
    `;
    const partialA = analyzePaystubText(partialMalformedGrossValid, 'TX');
    expect(partialA.extractedPay.grossPay).toBe(2400);
    expect(partialA.extractedPay.netPay).toBe(0);
    expect(partialA.extractedPay.hourlyRate).toBe(30);
    expect(partialA.extractedPay.hoursWorked).toBe(80);
    expect(partialA.extractedPay.overtimeHours).toBeUndefined();
    expect(partialA.extractedPay.calculatedAnnualSalary).toBe(62400);

    const partialMalformedGrossInvalid = `
      Pay Period: Bi-Weekly
      Gross Pay: $NaN
      Net Pay: $1,850.25
      Hourly Rate: $abc
      Regular Hours: $invalid
    `;
    const partialB = analyzePaystubText(partialMalformedGrossInvalid, 'TX');
    expect(partialB.extractedPay.grossPay).toBe(0);
    expect(partialB.extractedPay.netPay).toBe(1850.25);
    expect(partialB.extractedPay.hourlyRate).toBeUndefined();
    expect(partialB.extractedPay.hoursWorked).toBeUndefined();
    expect(partialB.extractedPay.calculatedAnnualSalary).toBe(0);
  });
});
