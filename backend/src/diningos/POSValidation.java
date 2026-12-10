package diningos;

import java.math.BigDecimal;
import java.sql.PreparedStatement;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.Set;

final class POSValidation {
    private POSValidation() {}

    static String requiredString(Map<String,Object> map,String key,int max) {
        Object value=map.get(key);
        if(!(value instanceof String text)||text.isBlank()) {
            throw new POSException.BadRequest(key+" is required.");
        }
        text=text.trim();
        if(text.length()>max) throw new POSException.BadRequest(key+" is too long.");
        return text;
    }

    static String optionalString(Map<String,Object> map,String key,int max) {
        Object value=map.get(key);
        if(value==null) return null;
        if(!(value instanceof String text)) throw new POSException.BadRequest(key+" must be a string.");
        text=text.trim();
        if(text.length()>max) throw new POSException.BadRequest(key+" is too long.");
        return text.isEmpty()?null:text;
    }

    static Long requiredPositiveId(Map<String,Object> map,String key) {
        Object value=map.get(key);
        if(!(value instanceof BigDecimal number) || number.stripTrailingZeros().scale()>0
                || number.signum()<=0) {
            throw new POSException.BadRequest(key+" must be a positive integer.");
        }
        try { return number.longValueExact(); }
        catch(ArithmeticException e) {
            throw new POSException.BadRequest(key+" must be a positive integer.");
        }
    }

    static Integer requiredPositiveInteger(Map<String,Object> map,String key) {
        Object value=map.get(key);
        if(!(value instanceof BigDecimal number) || number.stripTrailingZeros().scale()>0
                || number.signum()<=0) {
            throw new POSException.BadRequest(key+" must be a positive integer.");
        }
        try { return number.intValueExact(); }
        catch(ArithmeticException e) {
            throw new POSException.BadRequest(key+" must be a positive integer.");
        }
    }

    static BigDecimal requiredDecimal(Map<String,Object> map,String key) {
        Object value=map.get(key);
        if(!(value instanceof BigDecimal number)) {
            throw new POSException.BadRequest(key+" must be a decimal number.");
        }
        if(number.scale()>2) {
            throw new POSException.BadRequest(key+" supports at most 2 decimal places.");
        }
        return number;
    }

    static int queryInt(Map<String,String> query,String key,int defaultValue) {
        String value=query.get(key);
        if(value==null||value.isBlank()) return defaultValue;
        try {
            int result=Integer.parseInt(value);
            if(result<1) throw new NumberFormatException();
            return result;
        } catch(NumberFormatException e) {
            throw new POSException.BadRequest(key+" must be a positive integer.");
        }
    }

    static String optionalQuery(Map<String,String> query,String key) {
        String value=query.get(key);
        if(value==null||value.isBlank()) return null;
        String trimmed=value.trim();
        return trimmed.length()>100?null:trimmed;
    }

    static String allowedQuery(Map<String,String> query,String key,Set<String> allowed) {
        String value=query.get(key);
        if(value==null||value.isBlank()) return null;
        if(!allowed.contains(value.trim())) {
            throw new POSException.BadRequest("Invalid "+key+" filter.");
        }
        return value.trim();
    }

    static LocalDate dateQuery(Map<String,String> query,String key) {
        String value=query.get(key);
        if(value==null||value.isBlank()) return null;
        try { return LocalDate.parse(value.trim()); }
        catch(java.time.format.DateTimeParseException e) {
            throw new POSException.BadRequest(key+" must use YYYY-MM-DD.");
        }
    }

    static void bind(PreparedStatement ps,List<Object> params)throws SQLException {
        for(int i=0;i<params.size();i++) {
            Object value=params.get(i);
            if(value instanceof String s) ps.setString(i+1,s);
            else if(value instanceof Integer n) ps.setInt(i+1,n);
            else if(value instanceof Long n) ps.setLong(i+1,n);
            else if(value instanceof Timestamp t) ps.setTimestamp(i+1,t);
            else throw new SQLException("Unsupported query parameter type.");
        }
    }
}
