-- Governorate Arabic names were renamed; keep the stored copy on locations in sync.
UPDATE "Location" SET "governorateAr" = 'بابل الحلة' WHERE "governorate" = 'BABIL';
UPDATE "Location" SET "governorateAr" = 'الناصرية ذي قار' WHERE "governorate" = 'DHI_QAR';
UPDATE "Location" SET "governorateAr" = 'الديوانية' WHERE "governorate" = 'AL_QADISIYYAH';
UPDATE "Location" SET "governorateAr" = 'العمارة ميسان' WHERE "governorate" = 'MAYSAN';
UPDATE "Location" SET "governorateAr" = 'السماوة المثنى' WHERE "governorate" = 'MUTHANNA';
UPDATE "Location" SET "governorateAr" = 'موصل' WHERE "governorate" = 'NINAWA';
UPDATE "Location" SET "governorateAr" = 'الكوت واسط' WHERE "governorate" = 'WASIT';
