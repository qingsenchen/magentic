/** Exercise the authored listbox instead of the hidden form backing control. */
module.exports = async function chooseDropdown(page, selector, value) {
  const source = page.locator(selector);
  const index = await source.evaluate((select, wanted) => [...select.options].findIndex(option => option.value === wanted), value);
  if (index < 0) throw Error(`Missing option in ${selector}`);
  const wrapper = source.locator('..');
  await wrapper.locator('button.studio-select-trigger').click();
  await wrapper.locator(`.studio-select-menu [data-index="${index}"]`).click();
};
