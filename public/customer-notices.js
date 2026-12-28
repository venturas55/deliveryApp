// Order notices while any page of the shop is open. The server decides what is new.
(() => {
  const box=document.querySelector("[data-customer-notices]");
  if(!box)return;
  const title=document.title,shown=new Map();
  let busy=false;
  const current=location.pathname.startsWith("/tracking")?new URLSearchParams(location.search).get("id"):null;
  function paint(){
    box.replaceChildren(...[...shown.values()].map(notice=>{
      const item=document.createElement("div"),text=document.createElement("p"),order=document.createElement("strong"),
        link=document.createElement("a"),close=document.createElement("button");
      item.className="customer-notice";
      order.textContent=`Pedido #${notice.order_id}`;
      text.append(order,document.createElement("br"),[notice.message,
        notice.estimatedLabel&&`${notice.delivery_method==="pickup"?"Listo":"Llegará"} sobre las ${notice.estimatedLabel}.`,
        notice.cancel_reason].filter(Boolean).join(" "));
      link.href=`/tracking?id=${notice.order_id}`;link.textContent="Ver pedido";
      close.type="button";close.textContent="×";close.setAttribute("aria-label",`Cerrar aviso del pedido ${notice.order_id}`);
      close.addEventListener("click",()=>dismiss(notice));
      item.append(text,link,close);
      return item;
    }));
    document.title=shown.size?`(${shown.size}) ${title}`:title;
  }
  async function dismiss(notice){
    shown.delete(notice.order_id);paint();
    try{
      await fetch("/client/notices/seen",{method:"POST",body:new URLSearchParams({_csrf:box.dataset.csrf,order_id:notice.order_id,stage:notice.stage})});
    }catch{/* it will be shown again */}
  }
  async function check(){
    if(busy)return;
    busy=true;
    try{
      const response=await fetch("/client/notices",{cache:"no-store",signal:AbortSignal.timeout(10000)});
      if(!response.ok||response.redirected)return;
      // The tracking page already shows its own order.
      const notices=(await response.json()).filter(notice=>notice.order_id!==current);
      const key=list=>list.map(notice=>notice.order_id+notice.stage).join();
      if(key(notices)===key([...shown.values()]))return;
      shown.clear();
      for(const notice of notices)shown.set(notice.order_id,notice);
      paint();
    }catch{/* next check will retry */}finally{busy=false;}
  }
  check();
  setInterval(check,20000);
  document.addEventListener("visibilitychange",()=>{if(!document.hidden)check();});
})();
