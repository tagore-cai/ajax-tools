export function failedE2EResults(results, cases) {
  const casesById = new Map(cases.map((testCase) => [testCase.id, testCase]));
  return results.filter((result) => {
    if (result.state === 'fail' || result.state === 'error') return true;
    if (result.state !== 'miss') return false;
    return casesById.get(result.id)?.rule !== undefined;
  });
}

export function e2eExitCode(results, cases, pageErrors) {
  return failedE2EResults(results, cases).length || pageErrors.length ? 1 : 0;
}
