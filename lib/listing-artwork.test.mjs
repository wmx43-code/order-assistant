import { test } from 'node:test';
import assert from 'node:assert/strict';
import { configuredCanvaExample, listingNumbers, literalInscription, parseChartNumbers } from './listing-artwork.mjs';

const item={listingId:'1234567',sku:'Test',pieces:1,font:8,design:2,galleryHash:'gallery'};
const card={name:'Utensils',projectShop:'Studio',url:'https://www.canva.com/design/demo/edit'};
const config={canvaProject:card.name,canvaPages:{examplePage:10,fontPage:36,designPage:82}};
const record={sku:'Test',gallery:'gallery',pages:[10,36,82],designId:'demo',pieces:1,
  etsyFont:8,etsyDesign:2,canvaFont:4,canvaDesign:7,font:'Script',family:'fn1',design:'Heart',designAsset:'art1'};
const pick=(rows,patch={},order=item)=>configuredCanvaExample(order,card,{...config,...patch},
  rows.map((row,i)=>[item.listingId+'-'+i,{...record,...row}]));

test('同一素材页可以分别复用字体和图案编号，六行展示不会改变单件样例',()=>{
  const sample={indices:[0,1,2]};
  const got=pick([{etsyFont:5,etsyDesign:3,sample},{pieces:6,sample:{indices:[3,4,5]}}]);
  assert.equal(got.sample,sample);
  assert.equal(got.parts,undefined);
  assert.deepEqual(got.fontSelection,{name:'Script',family:'fn1'});
  assert.equal(got.designAsset,'art1');
  const legacy=pick([{pieces:6,design:'House',designAsset:undefined}]);
  assert.equal(legacy.canvaDesign,7);
  assert.equal(legacy.design,undefined);
  const mixed=pick([{etsyFont:5},{etsyDesign:3}]);
  assert.deepEqual([mixed.canvaFont,mixed.canvaDesign],[4,7]);
});

test('换 SKU、图库、项目、店铺、页码或冲突记录不复用，不自动猜同号',()=>{
  for(const change of [{sku:'Other'},{gallery:'changed'},{designId:'other'},{projectShop:'Other'},{pages:[10,36,81]},{etsyDesign:3}]) {
    assert.equal(pick([change]),null);
  }
  assert.equal(pick([{}, {canvaFont:6}]),null);
  assert.equal(pick([{}],{canvaProject:'Other'}),null);
  assert.equal(pick([], {canvaNumbers:'F8=3'}),null);
  assert.deepEqual(listingNumbers(item,{canvaNumbers:'F8=3'}),{canvaFont:3,canvaDesign:undefined});
  assert.equal(pick([{}],{}, {...item,listingId:'123456'}),null);
});

test('商家可声明同号或给出例外，改号后丢弃旧图层身份',()=>{
  const mapped=pick([{}],{canvaNumbers:'同号 F8=5'});
  assert.deepEqual([mapped.canvaFont,mapped.canvaDesign],[5,2]);
  assert.equal(mapped.fontSelection,undefined);
  assert.equal(mapped.designAsset,undefined);
  assert.deepEqual(parseChartNumbers('Ｆ８＝３，d2=7'),{font:{8:3},design:{2:7},same:false});
  for(const bad of ['0','D2=0','F4=1 F4=2','F3=abc','D1=1.5'])assert.throws(()=>parseChartNumbers(bad));
});

test('直读刻字只接受明确字面值，冲突、备注、换行和疑似指令需要复核',()=>{
  const make=text=>({text,defaults:[],inscriptionReview:{inputs:[{label:'text',value:text}],issues:[]}});
  assert.equal(literalInscription(make("Ana O’Neil 2026")),true);
  for(const text of ['Please use red','A / B','F4 D1 Mia','Mia\nAva','请刻字',''])assert.equal(literalInscription(make(text)),false);
  for(const mutate of [it=>it.inscriptionReview.issues.push('issue'),it=>it.defaults.push('Design'),
    it=>it.inscriptionReview.lineRequests=['split'],it=>it.text='Another',it=>it.inscriptionReview.inputs.push({label:'note',value:'Change'})]){
    const it=make('Ava');mutate(it);assert.equal(literalInscription(it),false);
  }
});
