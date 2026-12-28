import {readFile} from "node:fs/promises";
import {query,pool} from "../src/db.js";
function isAlreadyPresent(error){
  return ["ER_DUP_FIELDNAME","ER_DUP_KEYNAME"].includes(error.code)||[1060,1061].includes(Number(error.errno));
}
try{
  for(const file of ["001-customers.sql","002-customer-profile.sql","003-delivery-providers.sql","004-structured-delivery-addresses.sql","005-delivery-tracking.sql","006-delivery-verification.sql","007-delivery-method.sql","009-restaurant-address.sql","010-product-images.sql","011-order-sales-channel.sql","013-customer-password-setup.sql","014-sales-channel-telephone.sql","015-promotions.sql","016-customer-password-reset.sql","017-customer-profile-image.sql","018-legal-business-details.sql","019-auth-refresh-tokens.sql","020-restaurant-logo.sql","021-restaurant-customers.sql","022-order-scheduling.sql","023-payments-and-fees.sql","024-payment-gateways.sql","025-couriers.sql","026-order-estimate.sql","027-opening-hours.sql","028-product-options.sql","029-customer-notices.sql","030-menu-order.sql","031-order-confirmation.sql"]){
    const sql=await readFile(new URL("../migrations/"+file,import.meta.url),"utf8");
    for(const [index,statement] of sql.split(";").entries()){
      if(!statement.trim())continue;
      try{await query(statement)}
      catch(error){
        if(!isAlreadyPresent(error))throw error;
        console.warn(`Omitido objeto ya existente: ${file}, sentencia ${index+1} (${error.code||error.errno}).`);
      }
    }
  }
  console.log("Migraciones aplicadas.");
}finally{await pool.end()}
