# پژوهش طراحی Liquid Glass برای داشبورد فروش

## نمونه‌های GitHub

- در پیاده‌سازی Sohum Suthar، ظرف شیشه شعاع گوشه و برش را تعیین می‌کند. بازتاب لبه و نور هاور داخل همین ظرف قرار دارند، شعاع را از آن به ارث می‌برند و در دریافت ورودی ماوس دخالت نمی‌کنند. لایهٔ محتوا روی لایه‌های جلوه قرار می‌گیرد. [کد CSS](https://github.com/sohumsuthar/liquid-glass/blob/main/css/liquid-glass-core.css#L50-L60) · [لایهٔ نور هاور](https://github.com/sohumsuthar/liquid-glass/blob/main/css/liquid-glass-core.css#L338-L387)
- موتور xcyberpunkx0 شعاع را از CSS می‌خواند، شعاع کپسول را با اندازهٔ واقعی کنترل محدود می‌کند و سطح کیفیت را بر اساس مرورگر، دستگاه و ترجیحات دسترسی تنظیم می‌کند. مسیر شکست نور SVG این پروژه در Safari و Firefox غیرفعال است. این نمونه نشان می‌دهد که ظاهر پایه باید مستقل از شکست نور کامل طراحی شود. [پشتیبانی مرورگر و گزینه‌ها](https://github.com/xcyberpunkx0/liquid-glass#adaptive-quality-tiers)

## نمونه‌ها و راهنمای Figma

- نمونه‌های تصویری منتشرشده توسط Figma نوار ناوبری و منو با متن کوتاه و پرکنتراست، و داشبوردی با سطح خوانای جدول زیر لایهٔ شفاف را نشان می‌دهند. پنل افکت Glass کنترل‌های جداگانه‌ای برای شکست نور، عمق، پراکندگی رنگ و مات‌شدن دارد. Figma برای روی‌هم‌گذاشتن شیشه و Background Blur محدودیت رندر مستند کرده است. [نمونه‌های طراحی Figma](https://www.figma.com/resource-library/glassmorphism/#glassmorphism-examples-in-ui-design) · [راهنمای افکت Glass](https://help.figma.com/hc/en-us/articles/360041488473-Apply-effects-to-layers#glass)
- Figma شکل منحنی هر گوشه و اتصال ویژگی‌های Glass به متغیرها را پشتیبانی می‌کند. در نمونهٔ عملی ظرف شیشه‌ای Figma، زاویهٔ نور و شکست نور روی یک زمینهٔ مشخص تنظیم می‌شوند. برای دکمهٔ فروش، کافی است نور ملایم به تعامل پاسخ دهد و در همان خط دور کنترل محدود شود. [اعلام قابلیت‌های Glass](https://forum.figma.com/product-updates-3/glass-is-officially-out-of-beta-50185) · [نمونهٔ عملی Figma Draw](https://help.figma.com/hc/en-us/articles/38456797147415-Illustrate-a-flower-vase-using-shapes-transforms-and-the-glass-effect)
- Figma تأیید می‌کند که کیت رسمی iOS 26 اپل با افکت بومی Glass ساخته شده است و برای آزمایش عملی، فایل Glass Effect Playground را معرفی می‌کند. صفحه‌های Community برای هر دو فایل پاسخ ۴۰۳ دادند و اتصال Figma شناسهٔ عددی Community را به‌عنوان کلید فایل طراحی نپذیرفت. بررسی این بخش بر مستندات و نمونه‌های عمومی Figma تکیه دارد. [کیت رسمی iOS و iPadOS 26](https://www.figma.com/community/file/1527721578857867021/ios-and-ipados-26) · [Glass Effect Playground](https://www.figma.com/community/file/1522715486231239473/glass-effect-playground)

## کاربرد در طرح فروش

- «ایجاد قرارداد» اقدام اصلی صفحه است. رنگ تأکیدی و بازتاب ملایم لبه برای همین اقدام استفاده می‌شوند. شیشهٔ خوانا در لایهٔ ناوبری قرار می‌گیرد، گروه‌های میانبر سطح مات دارند و بازتاب هاور در شعاع همان کنترل برش می‌خورد. اپل در ارائهٔ طراحی خود، ناوبری را محل اصلی استفاده از شیشه و افزودن رنگ را راهی برای تأکید بر اقدامات اصلی معرفی می‌کند. [Meet Liquid Glass](https://developer.apple.com/videos/play/wwdc2025/219/)
- برای پیاده‌سازی بعد از تأیید طرح، جلوهٔ شیشه در سطح مؤلفه و توکن‌ مشترک سیستم طراحی سبلان بررسی می‌شود. در ارزیابی، گوشه‌های اولین و آخرین ردیف، فوکوس صفحه‌کلید، حالت روشن و تاریک و کاهش شفافیت و حرکت بررسی می‌شوند. [راهنمای سیستم طراحی سبلان](../design-system/README.md)
