import {query,transaction} from "../db.js";
import {httpError} from "./http-error.js";

// restaurants.category_order keeps the names of the categories, first to last. The order inside each one is products.sort_order.
function readOrder(value){
  try{const names=JSON.parse(value||"[]");return Array.isArray(names)?names:[]}catch{return []}
}
const categoryOf=product=>product.category||"";

// Rows come sorted by category,sort_order,id. A category without a place yet goes last, alphabetically.
export function sortMenu(products,categoryOrder){
  const places=new Map(readOrder(categoryOrder).map((name,index)=>[name,index]));
  const place=product=>places.get(categoryOf(product))??places.size;
  return [...products].sort((a,b)=>place(a)-place(b));
}

export function menuCategories(products){
  const groups=new Map();
  for(const product of products){
    if(!groups.has(categoryOf(product)))groups.set(categoryOf(product),[]);
    groups.get(categoryOf(product)).push(product);
  }
  return [...groups].map(([name,items])=>({name,products:items}));
}

export async function restaurantProducts(restaurantId,connection={query}){
  const [restaurant]=await connection.query("SELECT category_order FROM restaurants WHERE id=?",[restaurantId]);
  return sortMenu(await connection.query("SELECT * FROM products WHERE restaurant_id=? ORDER BY category,sort_order,id",[restaurantId]),restaurant?.category_order);
}

function swap(list,index,direction){
  if(index<0)throw httpError(404,"Ese elemento ya no está en la carta. Recarga la página.");
  const target=index+(direction==="up"?-1:1);
  if(target<0||target>=list.length)return false;
  [list[index],list[target]]=[list[target],list[index]];
  return true;
}

function withMenu(restaurantId,work){
  return transaction(async connection=>{
    const [restaurant]=await connection.query("SELECT category_order FROM restaurants WHERE id=? FOR UPDATE",[restaurantId]);
    return work(connection,menuCategories(await restaurantProducts(restaurantId,connection)),readOrder(restaurant?.category_order));
  });
}
const saveOrder=(connection,restaurantId,names)=>connection.query("UPDATE restaurants SET category_order=? WHERE id=?",[JSON.stringify(names),restaurantId]);

function change(restaurantId,direction,work){
  if(!["up","down"].includes(direction))throw httpError(400,"Movimiento no válido");
  return withMenu(restaurantId,work);
}

export const moveCategory=(restaurantId,name,direction)=>change(restaurantId,direction,async(connection,categories)=>{
  if(swap(categories,categories.findIndex(category=>category.name===name),direction))
    await saveOrder(connection,restaurantId,categories.map(category=>category.name));
});

export const moveProduct=(restaurantId,id,direction)=>change(restaurantId,direction,async(connection,categories)=>{
  const products=categories.map(category=>category.products).find(items=>items.some(product=>String(product.id)===String(id)))||[];
  if(!swap(products,products.findIndex(product=>String(product.id)===String(id)),direction))return;
  for(const [index,product] of products.entries())
    if(product.sort_order!==index+1)await connection.query("UPDATE products SET sort_order=? WHERE id=?",[index+1,product.id]);
});

// Names are compared in JS, letter by letter: MariaDB would take "pizzas" and "Pizzas" for the same one.
// Joining two categories cannot be undone, so it returns "exists" until merge confirms it.
export function renameCategory(restaurantId,from,to,merge=false){
  const name=String(to??"").trim();
  if(!name||name.length>80)throw httpError(400,"Escribe un nombre de hasta 80 caracteres");
  return withMenu(restaurantId,async(connection,categories,order)=>{
    const source=categories.find(category=>category.name===from),target=categories.find(category=>category.name===name);
    if(!source)throw httpError(404,"Esa categoría ya no está en la carta. Recarga la página.");
    if(source===target)return "renamed";
    if(target&&!merge)return "exists";
    // The articles that join another category go after the ones it already has.
    const last=target?Math.max(...target.products.map(product=>product.sort_order)):null;
    for(const [index,product] of source.products.entries())
      await connection.query("UPDATE products SET category=?,sort_order=? WHERE id=?",[name,target?last+index+1:product.sort_order,product.id]);
    if(order.length)
      await saveOrder(connection,restaurantId,categories.filter(category=>!target||category!==source).map(category=>category===source?name:category.name));
    if(from)for(const promotion of await connection.query("SELECT id,trigger_category,reward_category FROM promotions WHERE restaurant_id=? FOR UPDATE",[restaurantId])){
      if(![promotion.trigger_category,promotion.reward_category].includes(from))continue;
      const renamed=category=>category===from?name:category;
      await connection.query("UPDATE promotions SET trigger_category=?,reward_category=? WHERE id=?",[renamed(promotion.trigger_category),renamed(promotion.reward_category),promotion.id]);
    }
    return "renamed";
  });
}
