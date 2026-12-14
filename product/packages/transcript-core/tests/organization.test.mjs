import test from 'node:test';
import assert from 'node:assert/strict';
import {groupPath,groupAncestors,groupMatches,groupTree,tagCompletions} from '../src/organization.mjs';
test('group hierarchy retains direct membership and counts descendants without prefix collisions',()=>{
  const items=['Engineering','Engineering/splitcast','Engineering/splitcast/Capture','Engineering2',''];
  const tree=groupTree(items,x=>x);
  assert.equal(tree.count,5);assert.deepEqual(tree.items,['']);
  const node=tree.children.find(n=>n.name==='Engineering');
  assert.equal(node.count,3);assert.deepEqual(node.items,['Engineering']);
  assert.equal(node.children[0].children[0].path,'Engineering/splitcast/Capture');
  assert.equal(groupMatches(items[2],'group:Engineering'),true);assert.equal(groupMatches(items[3],'group:Engineering'),false);
  assert.equal(groupMatches('','ungrouped'),true);
  assert.equal(groupPath(' Engineering / splitcast // Capture '),'Engineering/splitcast/Capture');
  assert.deepEqual(groupAncestors(items[2]),items.slice(0,3));
});
test('tag completion replaces only current token and excludes already selected tags',()=>{
  assert.deepEqual(tagCompletions('active, vie',['active','viewer','Archive']),[{tag:'viewer',value:'active, viewer, '}]);
  assert.deepEqual(tagCompletions('active, ',['active','viewer']),[{tag:'viewer',value:'active, viewer, '}]);
});
