// Store sections, in list order, and the words that sort an item into one.
var SECTIONS = ["Produce","Bakery","Deli","Meat & Seafood","Dairy & Eggs","Frozen","Pantry & Canned","Breakfast & Cereal","Baking & Cooking","Condiments & Spices","Snacks","Beverages","Household & Cleaning","Personal Care","Health & Pharmacy","Baby","Pet","Other"];
// Stores with their own walking order, by store id (the id stays the same if the store is renamed).
// Used when that store is picked on the List tab. Every other store uses the order above.
var STORE_SECTIONS = {
  // Walmart Plano
  smwa24xg7ip7c: ["Health & Pharmacy","Personal Care","Other","Pet","Household & Cleaning","Baby","Beverages","Dairy & Eggs","Snacks","Breakfast & Cereal","Condiments & Spices","Baking & Cooking","Pantry & Canned","Meat & Seafood","Frozen","Deli","Produce","Bakery"]
};
function sectionOrder(storeId) {
  var own = STORE_SECTIONS[storeId] || [];
  return own.concat(SECTIONS.filter(function (s) { return own.indexOf(s) < 0; })); // never drop a section
}
var SECTION_WORDS = {
  "Produce":"apple,banana,orange,lemon,lime,grape,strawberry,strawberries,blueberry,blueberries,raspberry,raspberries,blackberry,blackberries,berries,avocado,tomato,potato,sweet potato,onion,green onion,garlic,ginger,lettuce,romaine,spinach,kale,arugula,cabbage,carrot,celery,cucumber,bell pepper,jalapeno,peppers,broccoli,cauliflower,zucchini,squash,mushroom,corn on the cob,cilantro,parsley,basil,mint,salad mix,peach,pear,plum,mango,pineapple,watermelon,melon,cantaloupe,cherry,cherries,kiwi,asparagus,green beans,brussels sprouts,radish,beet,okra,grapefruit,clementine,tangerine,nectarine,fresh herbs,produce",
  "Bakery":"bread,bagel,bun,hamburger buns,hot dog buns,roll,dinner rolls,tortilla,croissant,muffin,english muffin,donut,doughnut,cake,pie,baguette,pita,naan,sourdough,cupcake",
  "Deli":"deli,sliced turkey,turkey breast,ham,salami,pepperoni,prosciutto,roast beef,rotisserie chicken,hummus,lunch meat,cold cuts,bologna,pastrami,sliced cheese",
  "Meat & Seafood":"chicken,chicken breast,chicken thigh,wings,beef,ground beef,ground turkey,steak,brisket,pork,pork chop,bacon,sausage,lamb,ribs,salmon,shrimp,fish,tilapia,cod,catfish,crab,lobster,scallop,hot dog,meatball,tuna steak,turkey",
  "Dairy & Eggs":"milk,egg,butter,cheese,shredded cheese,cheddar,mozzarella,parmesan,yogurt,greek yogurt,cream,heavy cream,whipping cream,sour cream,cream cheese,half and half,cottage cheese,creamer,coffee creamer,margarine,almond milk,oat milk,soy milk,half n half,biscuits",
  "Frozen":"ice cream,pizza,frozen pizza,popsicle,frozen waffles,tater tots,french fries,frozen vegetables,frozen fruit,frozen dinner,ice",
  "Pantry & Canned":"applesauce,apple sauce,beans,black beans,pinto beans,refried beans,soup,broth,stock,tuna,tomato sauce,pasta sauce,marinara,salsa,peanut butter,jelly,jam,honey,rice,pasta,spaghetti,noodle,macaroni,mac and cheese,ramen,lentil,quinoa,pb,pb and j,mac n cheese,canned,diced tomatoes,tomato paste,chili",
  "Breakfast & Cereal":"cereal,oatmeal,oats,granola,pancake mix,syrup,maple syrup,pop tarts,breakfast bar",
  "Baking & Cooking":"flour,sugar,brown sugar,powdered sugar,baking soda,baking powder,yeast,vanilla,vanilla extract,chocolate chips,olive oil,evoo,vegetable oil,canola oil,cooking oil,oil,cooking spray,cornstarch,cornmeal,cake mix,brownie mix,shortening,breadcrumbs",
  "Condiments & Spices":"ketchup,mustard,mayo,mayonnaise,relish,hot sauce,bbq sauce,barbecue sauce,soy sauce,salad dressing,ranch,dressing,vinegar,salt,black pepper,pepper,spice,cinnamon,paprika,cumin,oregano,chili powder,garlic powder,onion powder,seasoning,steak sauce,worcestershire,pickle,olives",
  "Snacks":"chip,tortilla chips,potato chips,cracker,cookie,pretzel,popcorn,nuts,almonds,peanuts,cashews,candy,chocolate,granola bar,protein bar,trail mix,jerky,fruit snacks",
  "Beverages":"water,bottled water,sparkling water,soda,juice,orange juice,oj,apple juice,coffee,ground coffee,k cups,tea,beer,wine,kombucha,gatorade,powerade,sports drink,energy drink,lemonade,coke,pepsi,dr pepper,sprite,seltzer",
  "Household & Cleaning":"paper towels,toilet paper,tp,tissue,napkin,trash bags,garbage bags,dish soap,dishwasher pods,detergent,laundry detergent,fabric softener,dryer sheets,bleach,sponge,aluminum foil,foil,plastic wrap,ziploc,storage bags,batteries,light bulb,cleaner,disinfecting wipes,paper plates,cups,air freshener",
  "Personal Care":"shampoo,conditioner,body wash,bar soap,soap,hand soap,toothpaste,toothbrush,deodorant,razor,shaving cream,lotion,floss,mouthwash,sunscreen,cotton swabs,q tips",
  "Health & Pharmacy":"vitamin,ibuprofen,tylenol,acetaminophen,advil,aspirin,band aids,bandages,allergy,cough drops,cold medicine,medicine,antacid,first aid",
  "Baby":"diaper,baby wipes,baby formula,formula,baby food",
  "Pet":"dog food,cat food,cat litter,litter,dog treats,cat treats,pet food"
};

function normName(s) { return String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/['’]/g, '').replace(/[^a-z0-9]+/g, ' ').trim(); }

var SECTION_PHRASES = [];
Object.keys(SECTION_WORDS).forEach(function (section) {
  SECTION_WORDS[section].split(',').forEach(function (p) {
    SECTION_PHRASES.push({ section: section, len: p.length, re: new RegExp('(?:^| )' + p + '(?:s|es)?(?= |$)', 'g') });
  });
});

// The last matching word wins ("chicken broth" is broth). When two matches end at the
// same place, the longer one wins ("peanut butter" beats "butter").
function autoSection(name) {
  var n = normName(name), best = null;
  if (/(^| )frozen( |$)/.test(n)) return 'Frozen';
  if (/(^| )(canned|cans? of)( |$)/.test(n)) return 'Pantry & Canned';
  SECTION_PHRASES.forEach(function (p) {
    var m; p.re.lastIndex = 0;
    while ((m = p.re.exec(n))) {
      var end = m.index + m[0].length;
      if (!best || end > best.end || (end === best.end && p.len > best.len)) best = { end: end, len: p.len, section: p.section };
    }
  });
  return best ? best.section : 'Other';
}
