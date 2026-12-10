// Drive the release chooser through its visible summary and explicit disclosure action.
const summary = (page, name) => page.locator('.releaseSummaryRow[data-version-id]')
    .filter({ has: page.getByText(name, { exact: true }) });

async function expand(page, row) {
    const toggle = row.locator('.releaseToggle');
    if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
    const detail = page.locator('.releaseDetailRow');
    await detail.waitFor();
    return detail;
}

module.exports = { summary, expand };
