import {Router} from "express";
import rateLimit from "express-rate-limit";
import {clearSession,validateCsrf} from "../services/web-session.js";
import {advanceCourierOrder,courierDay,courierOrders,openCourierSession,readCourier,setCourierAvailability} from "../services/couriers.js";

const router=Router();
const accessLimit=rateLimit({windowMs:15*60*1000,max:30});
const layout="courier";

router.use("/repartidor",(req,res,next)=>{
  res.set({"Cache-Control":"no-store","Referrer-Policy":"no-referrer"});
  next();
});
router.get("/repartidor/acceso/:token",accessLimit,async(req,res)=>{
  if(await openCourierSession(res,req.params.token))return res.redirect(303,"/repartidor");
  res.status(401).render("courier/access",{layout,title:"Acceso de repartidores"});
});
router.use("/repartidor",async(req,res,next)=>{
  req.courier=await readCourier(req);
  if(!req.courier)return res.status(401).render("courier/access",{layout,title:"Acceso de repartidores"});
  next();
});
router.get("/repartidor",async(req,res)=>{
  const {courier}=req;
  res.render("courier/orders",{layout,title:"Mis repartos",refresh:true,
    courier:{name:courier.name,available:Number(courier.available)===1,restaurantName:courier.restaurant_name,
      restaurantPhone:courier.restaurant_phone?`tel:${String(courier.restaurant_phone).replace(/[^\d+]/g,"")}`:null},
    orders:await courierOrders(courier),day:await courierDay(courier)});
});
router.post("/repartidor/disponible",validateCsrf,async(req,res)=>{
  await setCourierAvailability(req.courier,req.body.available==="1");
  res.redirect(303,"/repartidor");
});
router.post("/repartidor/pedidos/:id/recogido",validateCsrf,async(req,res)=>{
  await advanceCourierOrder(req.courier,req.params.id,"pickup");
  res.redirect(303,"/repartidor");
});
router.post("/repartidor/pedidos/:id/entregado",validateCsrf,async(req,res)=>{
  await advanceCourierOrder(req.courier,req.params.id,"deliver",{collected:req.body.collected});
  res.redirect(303,"/repartidor");
});
router.post("/repartidor/salir",validateCsrf,(req,res)=>{
  clearSession(res,"courier");
  res.render("courier/access",{layout,title:"Sesión cerrada",closed:true});
});
export default router;
