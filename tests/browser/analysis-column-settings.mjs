import assert from 'node:assert/strict';

export async function checkColumnSettings(page) {
  const result=await page.evaluate(async()=>{
    const viewer=document.querySelector('perspective-viewer');
    const original=await viewer.save();
    try {
      const metric='New Column 1';
      await viewer.restore({plugin:'Datagrid',settings:true,columns:[metric],
        expressions:{[metric]:'"quantity" * 2'},aggregates:{[metric]:'sum'},
        group_by:['region'],split_by:['quantity'],filter:[],sort:[],plugin_config:{}});
      await viewer.flush();
      const opened=new Promise(resolve=>viewer.addEventListener('perspective-toggle-column-settings',event=>resolve(event.detail),{once:true}));
      await viewer.toggleColumnSettings(metric);
      const detail=await opened;
      await viewer.flush();
      const actual=await (await viewer.getView()).get_min_max(metric);
      const {getAnalysisWasmConnection}=await import('/src/lib/duckdbWasm.ts');
      const conn=await getAnalysisWasmConnection();
      const row=(await conn.query(`SELECT CAST(MIN(value) AS DOUBLE) AS min, CAST(MAX(value) AS DOUBLE) AS max
        FROM (SELECT SUM(quantity * 2) AS value FROM dashboard_source GROUP BY region,quantity)`)).toArray()[0].toJSON();
      await new Promise(resolve=>requestAnimationFrame(resolve));
      const error=document.querySelector('.explore-status[role="alert"]')?.textContent??'';
      await viewer.toggleColumnSettings(metric);
      return {detail,actual,expected:[row.min,row.max],error};
    } finally {
      // Clear the temporary expression and restore the exact starting settings,
      // including the default font checked by the next scenario.
      await viewer.reset(true);
      await viewer.restore(original);
      await viewer.flush();
    }
  });
  assert.equal(result.detail.open,true,'Column settings should open');
  assert.equal(result.detail.column_name,'New Column 1');
  assert.deepEqual(result.actual,result.expected,'Column style range must match grouped SQL');
  assert.equal(result.error,'','Opening column settings must not report an adapter error');
  return {feature:'split-column-settings',rangeMatches:true};
}

export async function checkExpressionCreation(page) {
  const viewer = page.locator('perspective-viewer');
  const original = await viewer.evaluate(el => el.save());
  const expressions = {...original.expressions};
  const save = viewer.locator('#psp-expression-editor-button-save');
  const editor = viewer.locator('#editor-container [contenteditable], #editor-container textarea').first();
  try {
    await viewer.evaluate(el => el.toggleConfig(true));
    for (const [index, expression] of ['"quantity" * 2', '"quantity" + 3'].entries()) {
      await viewer.locator('#add-expression').click();
      assert.equal(await save.isEnabled(), false, 'A blank expression cannot be saved');
      await editor.fill(expression);
      await save.click();
      const name = `New Column ${index + 1}`;
      expressions[name] = expression;
      const saved = await viewer.evaluate(async (el, {name, expression}) => {
        // Await each save before testing the result. waitForFunction can accept
        // the promise itself as truthy before its resolved value is available.
        const deadline = performance.now() + 5000;
        let current;
        do {
          current = (await el.save()).expressions;
          if (current[name] === expression) return current;
          await new Promise(resolve => setTimeout(resolve, 50));
        } while (performance.now() < deadline);
        return current;
      }, {name, expression});
      assert.deepEqual(saved, expressions, `Expected ${name} to be saved and previous expressions to be preserved`);
    }

    const values = await viewer.evaluate(async (el, names) => {
      await el.restore({columns:['quantity', ...names], group_by:[], split_by:[], sort:[], filter:[]});
      await el.flush();
      return (await el.getView()).to_json({start_row:0,end_row:3});
    }, Object.keys(expressions));
    assert.equal(values.length,3);
    for (const row of values) {
      assert.equal(row['New Column 1'], row.quantity * 2);
      assert.equal(row['New Column 2'], row.quantity + 3);
    }
    await viewer.locator('#add-expression').click();
    await editor.fill('"New Column 1" + 1');
    await viewer.locator('#psp-expression-editor-meta .error')
      .filter({hasText:/Referenced column.*New Column 1/i}).waitFor();
    assert.equal(await save.isEnabled(), false, 'An unsupported alias reference cannot be saved');
    return {feature:'expression-creation', columns:2, aliasError:true};
  } finally {
    await viewer.evaluate(async (el, config) => {
      await el.reset(true);
      await el.restore(config);
      await el.flush();
    }, original);
  }
}
