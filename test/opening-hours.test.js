import test,{after,before} from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {query,pool} from "../src/db.js";
import {createOrder,menu} from "../src/controllers/clients.js";
import {openingSchema,openingStatus,openTimeSlots,readOpening} from "../src/services/opening-hours.js";
import {addClosedDay,pauseOrders,removeClosedDay,saveHours} from "../src/services/opening-settings.js";

// 2026-10-14 is a Wednesday; Madrid is UTC+2.
const at=(time,day="2026-10-14")=>new Date(`${day}T${time}:00+02:00`);
const place=(days,extra={})=>({opening_json:JSON.stringify({days,...extra})});
const split=place({3:[["13:00","16:00"],["20:00","00:30"]],5:[["13:00","16:00"]]});
const labels=(restaurant,now)=>openTimeSlots(restaurant,now).map(slot=>slot.label);

test("without a timetable orders are always accepted",()=>{
  for(const restaurant of [{},{opening_json:null},{opening_json:"broken"}])
    assert.equal(openingStatus(restaurant,at("04:00")).open,true);
  assert.equal(labels({},at("22:50")).at(-1),"23:45");
});
test("split shifts, opening edges and shifts past midnight",()=>{
  for(const [time,open] of [["12:59",false],["13:00",true],["15:59",true],["16:00",false],["20:00",true],["23:59",true]])
    assert.equal(openingStatus(split,at(time)).open,open,time);
  assert.equal(openingStatus(split,at("00:29","2026-10-15")).open,true);
  assert.equal(openingStatus(split,at("00:30","2026-10-15")).open,false);
  // Tuesday has no shift that reaches Wednesday.
  assert.equal(openingStatus(split,at("00:15")).open,false);
  const slots=labels(split,at("15:20"));
  assert.deepEqual(slots.slice(0,3),["15:30","15:45","20:00"]);
});
test("the message says when it opens again",()=>{
  assert.equal(openingStatus(split,at("17:00")).next,"hoy a las 20:00");
  assert.equal(openingStatus(split,at("10:00","2026-10-13")).next,"mañana a las 13:00");
  assert.equal(openingStatus(split,at("17:00","2026-10-16")).next,"el miércoles a las 13:00");
  assert.equal(openingStatus(place({3:[["13:00","16:00"]]}),at("17:00")).next,"el miércoles a las 13:00");
});
test("closed days cancel their own shifts, including the part after midnight",()=>{
  const holiday=place({3:[["20:00","02:00"]],4:[["20:00","22:00"]]},{closed:["2026-10-14"]});
  assert.equal(openingStatus(holiday,at("21:00")).open,false);
  assert.equal(openingStatus(holiday,at("01:00","2026-10-15")).open,false);
  assert.equal(openingStatus(holiday,at("21:00")).next,"mañana a las 20:00");
});
test("a pause hides the hours it covers and may end after closing",()=>{
  const paused=place({3:[["13:00","16:00"]],4:[["13:00","16:00"]]},{pausedUntil:at("14:20").toISOString()});
  assert.equal(openingStatus(paused,at("14:00")).next,"hoy a las 14:20");
  assert.equal(labels(paused,at("14:00"))[0],"14:30");
  assert.equal(openingStatus(paused,at("14:20")).open,true);
  const late=place({3:[["13:00","16:00"]],4:[["13:00","16:00"]]},{pausedUntil:at("16:10").toISOString()});
  assert.equal(openingStatus(late,at("15:50")).next,"mañana a las 13:00");
});
test("search engines receive every shift",()=>{
  assert.equal(openingSchema({}),null);
  assert.deepEqual(openingSchema(split).map(item=>`${item.dayOfWeek} ${item.opens}-${item.closes}`),["Wednesday 13:00-16:00","Wednesday 20:00-00:30","Friday 13:00-16:00"]);
});

let restaurantId,customerId,productId;
before(async()=>{
  const suffix=randomUUID();
  restaurantId=Number((await query("INSERT INTO restaurants(name,slug,address) VALUES('Horario',?,'Local')",[`hours-${suffix}`])).insertId);
  productId=Number((await query("INSERT INTO products(restaurant_id,name,price_cents) VALUES(?,'Pizza',1000)",[restaurantId])).insertId);
  customerId=Number((await query("INSERT INTO customers(name,email,phone) VALUES('Cliente',?,'900000000')",[`hours-${suffix}@example.invalid`])).insertId);
});
after(async()=>{
  if(restaurantId)await query("DELETE FROM restaurants WHERE id=?",[restaurantId]);
  if(customerId)await query("DELETE FROM customers WHERE id=?",[customerId]);
  await pool.end();
});
const row=async()=>(await query("SELECT * FROM restaurants WHERE id=?",[restaurantId]))[0];
const allDay=Object.fromEntries([0,1,2,3,4,5,6].flatMap(day=>[[`d${day}_from1`,"00:00"],[`d${day}_to1`,"23:59"]]));

test("the form rejects incomplete and overlapping shifts",async()=>{
  const save=body=>saveHours(restaurantId,{enabled:"1",...body});
  for(const body of [{},{d1_from1:"13:00"},{d1_from1:"13:00",d1_to1:"25:00"},{d1_from1:"13:00",d1_to1:"13:00"},
    {d1_from1:"13:00",d1_to1:"16:00",d1_from2:"15:00",d1_to2:"20:00"},{d1_from1:"20:00",d1_to1:"01:00",d1_from2:"21:00",d1_to2:"22:00"}])
    await assert.rejects(async()=>save(body),error=>error.status===400,JSON.stringify(body));
  await save({d1_from1:"13:00",d1_to1:"16:00"});
  await saveHours(restaurantId,{});
  assert.equal(readOpening(await row()).days,null);
});
test("closed days are validated, sorted and removed",async()=>{
  const now=at("12:00");
  for(const day of ["2026-02-30","2026-10-13","hoy",undefined])
    await assert.rejects(async()=>addClosedDay(restaurantId,day,now),error=>error.status===400,String(day));
  await addClosedDay(restaurantId,"2026-12-25",now);await addClosedDay(restaurantId,"2026-10-14",now);await addClosedDay(restaurantId,"2026-12-25",now);
  assert.deepEqual(readOpening(await row()).closed,["2026-10-14","2026-12-25"]);
  await removeClosedDay(restaurantId,"2026-10-14");
  assert.deepEqual(readOpening(await row()).closed,["2026-12-25"]);
});
test("pausing for the rest of the day ends at local midnight, also when clocks change",async()=>{
  for(const [now,end] of [[at("12:34"),"2026-10-14T22:00:00.000Z"],[new Date("2026-10-25T00:30:00Z"),"2026-10-25T23:00:00.000Z"],[new Date("2027-03-28T00:30:00Z"),"2027-03-28T22:00:00.000Z"]]){
    await pauseOrders(restaurantId,"today",now);
    assert.equal(readOpening(await row()).pausedUntil,end);
  }
  await pauseOrders(restaurantId,"off");
  assert.equal(readOpening(await row()).pausedUntil,null);
});
test("the server refuses orders while closed or paused",async()=>{
  const place=()=>createOrder({customer:{sub:customerId},body:{restaurant_id:restaurantId,delivery_method:"pickup",items:[{product_id:productId,quantity:1}]}});
  await pauseOrders(restaurantId,"60");
  await assert.rejects(place(),error=>error.status===422&&/no aceptamos pedidos/.test(error.message));
  const shown=await menu({query:{restaurant_id:String(restaurantId)}});
  assert.equal(shown.opening.paused,true);
  await pauseOrders(restaurantId,"off");
  await saveHours(restaurantId,{enabled:"1",...allDay});
  if(openingStatus(await row()).open)assert.ok((await place()).id);
  await addClosedDay(restaurantId,new Date(Date.now()).toLocaleDateString("sv-SE",{timeZone:"Europe/Madrid"}));
  await assert.rejects(place(),error=>error.status===422&&/Cerrado ahora\. Abrimos mañana a las 00:00/.test(error.message));
});
