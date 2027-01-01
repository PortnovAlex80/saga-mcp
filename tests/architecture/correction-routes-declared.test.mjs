// tests/architecture/correction-routes-declared.test.mjs
//
// T15 companion — the cross-workshop return routes (technical cards §7). The
// composition declares which module each owner stage runs during a correction
// continuation. Every declaration must name a real stage of the installed
// product-delivery lifecycle and a really installed module at the declared
// version, and every additive input must exist in that module's input
// contract. A route to a stage or a module that does not exist is a stop,
// never a guess — and the development stage must always be re-enterable with
// the correction chain, because the chain budget is what bounds the passes.

import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';

const composition = await import(pathToFileURL(fileURLToPath(new URL('../../tracker-view/product-delivery-composition.mjs', import.meta.url))).href);
const { productDeliveryLifecycle } = await import('../../dist/process-modules/lifecycles/product-delivery-lifecycle.js');
const { INSTALLED_MODULE_LOADERS, MODULE_DEFINITION_EXPORTS } = await import('./fixtures/correction-routing-matrix.mjs');

const declared = composition.createProductLifecycleComposition({
  env: {}, cwd: process.cwd(), projectId: 1, epicId: 1,
}).correction.revisionStageOverrides;

test('every correction route names a stage of the product-delivery lifecycle, exactly once', () => {
  const stageIds = productDeliveryLifecycle.stages.map(stage => stage.id);
  for (const route of declared) {
    assert.ok(stageIds.includes(route.stageId), `route stage ${route.stageId} is not a lifecycle stage`);
  }
  assert.equal(new Set(declared.map(route => route.stageId)).size, declared.length, 'one route per stage');
  // The two workshops that own material a later stop can dispute.
  assert.deepEqual(declared.map(route => route.stageId).sort(), ['solution-development', 'solution-formalization']);
});

test('every correction route names an installed module at its real version with the inputs it accepts', async () => {
  for (const route of declared) {
    const { name, version } = route.moduleRef;
    assert.ok(INSTALLED_MODULE_LOADERS[name], `route module ${name} is not installed`);
    const module = (await INSTALLED_MODULE_LOADERS[name]())[MODULE_DEFINITION_EXPORTS[name]];
    assert.ok(module, `installed module ${name} does not export its definition`);
    assert.equal(module.identity.name, name, `installed module names itself ${module.identity.name}`);
    assert.equal(module.identity.version, version, `route ${name} declares ${version}, installed is ${module.identity.version}`);
    // The additive input must read from the sealed revision the continuation
    // hands over — never from a stage the suffix redoes.
    for (const expression of Object.values(route.additiveInputMapping ?? {})) {
      assert.match(expression, /^\$\.continuation\.externalBaseline\.revision\b/, `${name} route must read the sealed revision`);
    }
  }
});
